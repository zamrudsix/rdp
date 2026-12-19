// ═══════════════════════════════════════════════════════════
//  YTmads Studio — PENGELOLA TOKEN OAUTH ("token unlimited")
//
//  Cara kerja token Google:
//    • access_token  → umur 1 JAM, harus sering diperbarui
//    • refresh_token → TIDAK punya masa berlaku, dipakai untuk
//                      meminta access_token baru
//
//  Jadi "unlimited" itu bukan trik sulit: cukup
//     1 refresh_token yang AWET + pembaruan access_token otomatis.
//
//  Tiga hal yang membuat token MATI sebelum waktunya, dan
//  semuanya ditangani di modul ini:
//
//   (1) refresh_token TERHAPUS saat pembaruan.
//       Jawaban Google saat refresh TIDAK menyertakan refresh_token
//       lagi. Kode lama menimpanya dengan string kosong → token
//       hilang permanen setelah refresh pertama.  → di sini token
//       lama selalu dipertahankan.
//
//   (2) Aplikasi Google Cloud masih berstatus "Testing".
//       Refresh token aplikasi Testing DIHAPUS Google setelah 7 hari.
//       → modul ini memberi peringatan jelas di log & UI, plus
//         penghitung umur token.
//
//   (3) Batas 50 refresh token per akun+client.
//       Setiap login ulang menerbitkan token baru; token ke-51
//       membunuh yang paling lama. → login ulang dipakai ulang
//       bila refresh_token masih ada dan masih sehat.
// ═══════════════════════════════════════════════════════════
'use strict';

const db = require('./db');
const logbuf = require('./logbuf');

// Refresh proaktif 5 menit sebelum access token habis
const AMBANG_SEGAR_MS = 5 * 60 * 1000;
// Umur refresh token aplikasi "Testing" menurut Google
const UMUR_TOKEN_TESTING_HARI = 7;

// Cegah pembaruan ganda serentak untuk channel yang sama
const sedangPerbarui = new Map();

// ── Baca / tulis token ────────────────────────────────────────────────
function bacaToken(channelId, credentialId, ketat = false) {
  const d = db.getDB();
  if (!d) return null;
  try {
    if (credentialId) {
      const r1 = d.exec(
        "SELECT * FROM oauth_tokens WHERE channel_id = ? AND credential_id = ? ORDER BY id DESC LIMIT 1",
        [channelId, String(credentialId)]
      );
      if (r1[0] && r1[0].values.length) {
        const baris = r1[0].values[0];
        const o = {};
        r1[0].columns.forEach((c, i) => { o[c] = baris[i]; });
        return o;
      }
    }
    if (credentialId && ketat) return null;
    const r = d.exec('SELECT * FROM oauth_tokens WHERE channel_id = ? ORDER BY id DESC LIMIT 1', [channelId]);
    if (!r[0] || !r[0].values.length) return null;
    const baris = r[0].values[0];
    const o = {};
    r[0].columns.forEach((c, i) => { o[c] = baris[i]; });
    return o;
  } catch (_) { return null; }
}

function semuaToken() {
  const d = db.getDB();
  if (!d) return [];
  try {
    const r = d.exec('SELECT * FROM oauth_tokens ORDER BY channel_id');
    if (!r[0]) return [];
    return r[0].values.map(v => {
      const o = {}; r[0].columns.forEach((c, i) => { o[c] = v[i]; });
      return o;
    });
  } catch (_) { return []; }
}

/**
 * Channel PERTAMA yang punya token OAuth (login).
 *
 * Dipakai untuk panggilan API yang TIDAK terikat channel tertentu, misalnya
 * `videoCategories.list` (daftar kategori per negara) — token channel mana
 * pun sah untuk endpoint itu.
 *
 * @returns {{id:string, refresh_token?:string, access_token?:string}|null}
 */
function channelPertama() {
  const semua = semuaToken();
  if (!semua.length) return null;
  // Utamakan yang punya refresh_token (tidak akan mati dalam 1 jam)
  const awet = semua.find(t => t.refresh_token);
  const pilih = awet || semua[0];
  return { ...pilih, id: pilih.channel_id || pilih.channelId || '' };
}

/**
 * Simpan token — INTI PERBAIKAN.
 * refresh_token yang lama TIDAK PERNAH ditimpa dengan kosong.
 */
function simpanToken(channelId, tokensBaru, meta = {}) {
  const d = db.getDB();
  if (!d) return null;
  const credId = String((meta && meta.credentialId) || (tokensBaru && tokensBaru.credential_id) || '');
  // Saat menyimpan login untuk credential tertentu, WAJIB cari token
  // milik credential itu saja. Jangan fallback ke token credential lain,
  // karena fallback lama membuat login credential ke-2 menimpa credential ke-1.
  const lama = (credId ? bacaToken(channelId, credId, true) : bacaToken(channelId)) || {};

  const refreshToken = (tokensBaru && tokensBaru.refresh_token) || lama.refresh_token || '';
  const accessToken = (tokensBaru && tokensBaru.access_token) || lama.access_token || '';
  const expiry = (tokensBaru && tokensBaru.expiry_date) || lama.expiry_date || 0;
  const scope = (tokensBaru && tokensBaru.scope) || lama.scope || '';
  const ytId = meta.youtubeChannelId || (tokensBaru && tokensBaru.youtube_channel_id) || lama.youtube_channel_id || '';
  const ytNama = meta.youtubeChannelName || (tokensBaru && tokensBaru.youtube_channel_name) || lama.youtube_channel_name || '';

  // Apakah refresh_token benar-benar BARU diterbitkan? (untuk penghitung umur)
  const refreshBaru = !!(tokensBaru && tokensBaru.refresh_token && tokensBaru.refresh_token !== lama.refresh_token);
  const diterbitkan = refreshBaru ? new Date().toISOString() : (lama.refresh_diterbitkan || new Date().toISOString());

  try {
    if (lama.id) {
      d.run(`UPDATE oauth_tokens SET youtube_channel_id=?, youtube_channel_name=?, access_token=?,
        refresh_token=?, expiry_date=?, scope=?, refresh_diterbitkan=?, credential_id=?, updated_at=datetime('now') WHERE id=?`,
        [ytId, ytNama, accessToken, refreshToken, expiry, scope, diterbitkan, credId || lama.credential_id || '', lama.id]);
    } else {
      d.run(`INSERT INTO oauth_tokens (channel_id, youtube_channel_id, youtube_channel_name,
        access_token, refresh_token, expiry_date, scope, refresh_diterbitkan, credential_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [channelId, ytId, ytNama, accessToken, refreshToken, expiry, scope, diterbitkan, credId]);
    }
    db.saveDB();
    if (refreshBaru) {
      logbuf.sukses('token', `Refresh token BARU diterbitkan untuk ${channelId} — berlaku jangka panjang`);
    }
  } catch (e) {
    logbuf.galat('token', 'Gagal menyimpan token: ' + e.message);
  }
  return bacaToken(channelId);
}

// ── Klien OAuth dari kredensial channel ───────────────────────────────
//  Urutan sumber kredensial:
//   1. Kredensial yang ditunjuk channel (menu Setting → Client ID/Secret)
//   2. Kredensial aktif pertama di menu Setting
//   3. Kredensial milik channel itu sendiri (cara lama, tetap didukung)
function klienChannel(channelId, opsiKlien = {}) {
  const d = db.getDB();
  if (!d) throw new Error('Database belum siap');
  const r = d.exec('SELECT * FROM channels WHERE id = ?', [channelId]);
  if (!r[0] || !r[0].values.length) throw new Error('Channel tidak ditemukan: ' + channelId);
  const ch = {}; const brs = r[0].values[0]; r[0].columns.forEach((c, i) => { ch[c] = brs[i]; });

  let clientId = '', rahasia = '';

  // 1 & 2 — kredensial dari pool channel (rolling kuota)
  try {
    const kred = require('./kredensial');
    const k = (opsiKlien && opsiKlien.kred) || kred.kredensialUntukChannel(channelId);
    if (k && k.clientId && k.clientSecret) {
      clientId = k.clientId;
      rahasia = k.clientSecret;
      ch._credentialId = k.id;
    }
  } catch (_) { /* modul kredensial opsional */ }

  // 3 — cadangan: kredensial milik channel
  if (!clientId || !rahasia) {
    clientId = ch.youtube_client_id || '';
    rahasia = ch.youtube_client_secret || '';
    try {
      const { decrypt } = require('./youtube');
      rahasia = decrypt(rahasia) || rahasia;
    } catch (_) { /* mungkin tidak terenkripsi */ }
  }

  if (!clientId || !rahasia) {
    throw new Error('Client ID / Client Secret belum diisi. Buka menu Setting → Kredensial OAuth (Client ID & Client Secret) lalu isi sekali untuk semua channel.');
  }
  const { OAuth2Client } = require('google-auth-library');
  return { ch, klien: new OAuth2Client(clientId, rahasia, 'http://localhost') };
}

// ── Token akses yang selalu segar (single-flight) ─────────────────────
async function tokenAkses(channelId, opsi = {}) {
  const kunciKred = (opsi.kred && opsi.kred.id) || 'auto';
  const kunci = channelId + '|' + kunciKred + '|' + (opsi.paksa ? 'paksa' : 'normal');
  if (sedangPerbarui.has(kunci)) return sedangPerbarui.get(kunci);

  const kerja = (async () => {
    const tok = bacaToken(channelId, opsi.kred && opsi.kred.id);
    if (!tok) throw new Error('Belum ada token OAuth — sambungkan akun Google dulu');
    if (!tok.refresh_token && !opsi.izinkanTanpaRefresh) {
      throw new Error('Refresh token tidak ada. Sambungkan ulang akun Google (login sekali).');
    }

    const sisaMs = Number(tok.expiry_date || 0) - Date.now();

    // HEMAT: dulu setiap permintaan dengan `kred` (semua panggilan YouTube lewat
    // denganRolling) SELALU refresh ke Google → 1 request OAuth ekstra per panggilan
    // API. Sekarang access token yang masih berlaku dan MILIK kredensial itu
    // sendiri (baris token dengan credential_id yang sama, pencarian ketat) dipakai
    // ulang. Token milik proyek/kredensial lain tetap TIDAK dipakai, jadi kuota
    // tetap tercatat di proyek yang benar. `paksa: true` tetap memaksa refresh.
    if (opsi.kred && !opsi.paksa) {
      const tokKred = bacaToken(channelId, opsi.kred.id, true);
      if (tokKred && tokKred.access_token && tokKred.refresh_token &&
          String(tokKred.credential_id || '') === String(opsi.kred.id)) {
        const sisaKred = Number(tokKred.expiry_date || 0) - Date.now();
        if (sisaKred >= AMBANG_SEGAR_MS) {
          return { accessToken: tokKred.access_token, segar: false, sisaMenit: Math.round(sisaKred / 60000) };
        }
      }
    }

    // Kalau kredensial dipaksa (rolling 403), JANGAN pakai access token cache
    // milik proyek lama — harus refresh memakai Client ID yang baru.
    const perlu = opsi.paksa || !!opsi.kred || !tok.access_token || sisaMs < AMBANG_SEGAR_MS;

    if (!perlu) {
      return { accessToken: tok.access_token, segar: false, sisaMenit: Math.round(sisaMs / 60000) };
    }

    const kredMod = (() => { try { return require('./kredensial'); } catch (_) { return null; } })();
    let kredAktif = opsi.kred || null;
    try { if (!kredAktif) kredAktif = kredMod && kredMod.kredensialUntukChannel(channelId); } catch (_) {}

    const cobaRefresh = async (kred) => {
      const { klien } = klienChannel(channelId, { kred });
      const cid = (kred && kred.clientId) || '';
      // Jangan sisipkan access token lama. Kalau disisipkan, library Google
      // mengembalikan token cache → rolling pura-pura, kuota tetap proyek lama.
      klien.setCredentials({ refresh_token: tok.refresh_token || undefined });
      let credentials;
      try {
        const r = await klien.refreshAccessToken();
        credentials = (r && r.credentials) || klien.credentials || {};
      } catch (e1) {
        // Cadangan: getAccessToken tanpa access token lama
        const hasil = await klien.getAccessToken();
        credentials = klien.credentials || {};
        if (hasil && hasil.token && !credentials.access_token) credentials.access_token = hasil.token;
      }
      const access = credentials.access_token || '';
      if (!access) throw new Error('Google tidak mengembalikan access token');
      if (opsi.kred && tok.access_token && access === tok.access_token) {
        const e = new Error('Token tidak berganti (masih token lama) untuk ' + cid);
        e.kode = 403;
        throw e;
      }
      logbuf.info('token', `Token baru lewat ${kred && kred.id} · client ${String(cid).slice(0, 18)}…`);
      return { hasil: { token: access }, klien, kred, credentials };
    };

    let hasil, klien;
    try {
      const r = await cobaRefresh(kredAktif);
      hasil = r.hasil; klien = r.klien;
    } catch (e) {
      const pesan = String(e.message || e);
      if (/invalid_grant/i.test(pesan) && !opsi.kred) {
        logbuf.galat('token', `Refresh token MATI untuk ${channelId} — perlu login ulang`, pesan);
        const kesalahan = new Error(
          'Refresh token sudah tidak berlaku. Penyebab paling umum: aplikasi Google Cloud masih berstatus ' +
          '"Testing" (Google menghapus refresh token Testing setelah 7 hari), atau akses dicabut. ' +
          'Ubah status aplikasi menjadi "In production" lalu login ulang sekali.');
        kesalahan.kode = 'refresh_mati';
        throw kesalahan;
      }
      // Kalau pemanggil sudah menentukan kred (rolling), JANGAN lompat ke kred lain
      // di sini — biar denganRolling yang mengatur urutannya.
      if (opsi.kred) throw e;
      if (kredMod && (kredMod.errorKuota(e) || /invalid_client|unauthorized_client/i.test(pesan))) {
        if (kredAktif) kredMod.tandaiHabis(kredAktif.id, pesan);
        const pool = typeof kredMod.daftarKandidatRolling === 'function'
          ? kredMod.daftarKandidatRolling(channelId)
          : [];
        let sukses = false;
        for (const ganti of pool) {
          if (kredAktif && ganti.id === kredAktif.id) continue;
          logbuf.ingat('token', `Rolling token ke ${ganti.id} (${ganti.label || ganti.clientId})`);
          try {
            const r2 = await cobaRefresh(ganti);
            hasil = r2.hasil; klien = r2.klien; kredAktif = ganti;
            sukses = true;
            break;
          } catch (e2) {
            kredMod.tandaiHabis(ganti.id, e2.message);
          }
        }
        if (!sukses) throw new Error('Gagal memperbarui access token: ' + pesan);
      } else {
        throw new Error('Gagal memperbarui access token: ' + pesan);
      }
    }

    const accessToken = (hasil && hasil.token) ? hasil.token : hasil;
    if (!accessToken) throw new Error('Google tidak mengembalikan access token');

    // Google memberi tahu masa berlaku lewat res.data.expiry_date (bila ada)
    let expiry = Date.now() + 3500 * 1000;
    try {
      const cred = klien.credentials || {};
      if (cred.expiry_date) expiry = Number(cred.expiry_date);
    } catch (_) {}

    simpanToken(channelId, { access_token: accessToken, expiry_date: expiry }, { credentialId: kredAktif && kredAktif.id });
    logbuf.info('token', `Access token diperbarui otomatis untuk ${channelId} (berlaku 1 jam)`);
    return { accessToken, segar: true, sisaMenit: Math.round((expiry - Date.now()) / 60000) };
  })();

  sedangPerbarui.set(kunci, kerja);
  try { return await kerja; }
  finally { sedangPerbarui.delete(kunci); }
}

// ── Kesehatan token per channel ───────────────────────────────────────
function kesehatan(channelId) {
  const tok = bacaToken(channelId);
  if (!tok) {
    return {
      channelId, ada: false, status: 'belum-login',
      pesan: 'Belum disambungkan ke akun Google',
      saran: 'Buka menu Channel → Login Google (cukup sekali)'
    };
  }

  const adaRefresh = !!tok.refresh_token;
  const sisaAccessMenit = tok.expiry_date ? Math.round((Number(tok.expiry_date) - Date.now()) / 60000) : null;
  const umurHari = tok.refresh_diterbitkan
    ? Math.floor((Date.now() - new Date(tok.refresh_diterbitkan).getTime()) / 86400000)
    : null;

  let status = 'sehat';
  let pesan = 'Token sehat — pembaruan otomatis berjalan';
  let saran = 'Tidak perlu login ulang. Login cukup sekali.';

  if (!adaRefresh) {
    status = 'tanpa-refresh';
    pesan = 'Access token ada, tapi refresh token tidak tersimpan';
    saran = 'Login ulang sekali agar refresh token tersimpan (akan awet)';
  } else if (umurHari != null && umurHari >= UMUR_TOKEN_TESTING_HARI) {
    status = 'berisiko';
    pesan = `Refresh token berumur ${umurHari} hari. Google menghapus refresh token aplikasi berstatus ` +
      `"Testing" setelah ${UMUR_TOKEN_TESTING_HARI} hari.`;
    saran = 'Google Cloud Console → APIs & Services → OAuth consent screen → Publish app ' +
      '(Testing → In production). Setelah itu token tidak akan kedaluwarsa lagi.';
  } else if (umurHari != null && umurHari >= UMUR_TOKEN_TESTING_HARI - 2) {
    status = 'mendekati-batas';
    pesan = `Refresh token berumur ${umurHari} hari (batas aplikasi Testing: ${UMUR_TOKEN_TESTING_HARI} hari)`;
    saran = 'Segera ubah status aplikasi OAuth menjadi "In production" di Google Cloud Console';
  }

  return {
    channelId, ada: true, status, pesan, saran,
    adaRefreshToken: adaRefresh,
    umurRefreshHari: umurHari,
    batasTestingHari: UMUR_TOKEN_TESTING_HARI,
    sisaAccessMenit,
    scope: tok.scope || '',
    youtubeChannelId: tok.youtube_channel_id || '',
    diperbarui: tok.updated_at || ''
  };
}

function kesehatanSemua() {
  const d = db.getDB();
  if (!d) return [];
  let daftar = [];
  try {
    const r = d.exec('SELECT id, name FROM channels ORDER BY name');
    if (r[0]) daftar = r[0].values.map(v => ({ id: v[0], nama: v[1] }));
  } catch (_) {}
  return daftar.map(c => ({ nama: c.nama, ...kesehatan(c.id) }));
}

// ── Perbarui semua token (dijalankan berkala di latar) ────────────────
async function segarkanSemua() {
  const tok = semuaToken();
  const hasil = [];
  for (const t of tok) {
    if (!t.refresh_token) {
      hasil.push({ channelId: t.channel_id, ok: false, pesan: 'tanpa refresh token' });
      continue;
    }
    try {
      await tokenAkses(t.channel_id, { paksa: true });
      hasil.push({ channelId: t.channel_id, ok: true });
    } catch (e) {
      hasil.push({ channelId: t.channel_id, ok: false, pesan: e.message, kode: e.kode || '' });
    }
  }
  const gagal = hasil.filter(h => !h.ok).length;
  if (gagal) logbuf.ingat('token', `Penyegaran token: ${hasil.length - gagal} berhasil, ${gagal} gagal`);
  else if (hasil.length) logbuf.info('token', `Penyegaran token: ${hasil.length} channel sehat`);
  return hasil;
}

// ── Apakah channel sudah punya token awet? ────────────────────────────
function punyaTokenAwet(channelId) {
  const tok = bacaToken(channelId);
  return !!(tok && tok.refresh_token);
}

function statusKredensialChannel(channelId, credentialIds) {
  const ids = Array.isArray(credentialIds) ? credentialIds : [];
  const semua = semuaToken().filter(t =>
    String(t.channel_id || '') === String(channelId) &&
    (t.refresh_token || t.access_token)
  );
  return ids.map((id, i) => {
    const sid = String(id);
    const match = semua.some(t => String(t.credential_id || '') === sid);
    // Token lama sebelum multi-credential tidak memiliki credential_id.
    // Hanya anggap sebagai kredensial pertama agar tidak membuat semua pill hijau.
    const cadangan = !!(i === 0 && !match && semua.some(t => !t.credential_id));
    return { id, tersambung: match || cadangan };
  });
}

/** Status login SEMUA kredensial OAuth, dipakai halaman Setting. */
function statusSemuaKredensial(credentialIds) {
  const ids = Array.isArray(credentialIds) ? credentialIds.map(String) : [];
  const semua = semuaToken().filter(t => t.refresh_token || t.access_token);
  const hasil = {};
  ids.forEach(id => {
    hasil[id] = semua.some(t => String(t.credential_id || '') === id);
  });
  return hasil;
}

module.exports = {
  bacaToken, semuaToken, simpanToken, klienChannel, tokenAkses,
  kesehatan, kesehatanSemua, segarkanSemua, punyaTokenAwet,
  channelPertama, statusKredensialChannel, statusSemuaKredensial,
  UMUR_TOKEN_TESTING_HARI
};
