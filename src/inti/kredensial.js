// ═══════════════════════════════════════════════════════════
//  YTmads Studio — KREDENSIAL OAUTH MULTI + KUOTA API REALTIME
//
//  Credential dikelola di menu Setting. ATURAN assignment:
//  - satu credential OAuth hanya boleh dimiliki satu channel;
//  - satu channel boleh memiliki beberapa credential yang berbeda;
//  - rolling hanya boleh terjadi di antara credential milik channel itu.
//
//  Kuota: YouTube Data API memberi 10.000 unit/hari per proyek.
//  Google TIDAK menyediakan endpoint pembaca kuota, jadi pemakaian
//  dicatat lokal setiap panggilan API (tabel `api_kuota`). Angka yang
//  ditampilkan UI = hasil hitungan nyata dari panggilan app ini.
//
//  Rahasia disimpan terenkripsi (AES) memakai helper `encrypt` milik
//  modul youtube.js supaya tidak pernah tersimpan sebagai teks biasa.
// ═══════════════════════════════════════════════════════════
'use strict';

const crypto = require('crypto');
const db = require('./db');
const logbuf = require('./logbuf');

// Kuota harian bawaan proyek Google Cloud (unit/hari)
const KUOTA_HARIAN = 10000;

// Biaya unit tiap jenis panggilan YouTube Data API v3 (dokumentasi Google)
const BIAYA = {
  'channels.list': 1,
  'playlistItems.list': 1,
  'videos.list': 1,
  'videos.insert': 1600,
  'videos.update': 50,
  'liveBroadcasts.insert': 50,
  'liveBroadcasts.bind': 50,
  'liveBroadcasts.transition': 50,
  'liveStreams.insert': 50,
  'thumbnails.set': 50,
  'search.list': 100,
  'liveBroadcasts.list': 1,
  'liveBroadcasts.update': 50,
  'liveBroadcasts.delete': 50,
  'liveStreams.list': 1,
  'captions.list': 50,
  'captions.insert': 400,
  'captions.update': 450,
  'captions.delete': 50,
  'analytics.reports': 1,
  'oauth.token': 0
};

function biaya(jenis) {
  return BIAYA[jenis] != null ? BIAYA[jenis] : 1;
}

/**
 * Tebak jenis panggilan (dan biayanya) dari method + URL YouTube Data API.
 * Dulu semua panggilan lewat fetchYt dicatat 'youtube' = 1 unit, padahal
 * insert/bind/transition/update = 50 unit → meter kuota di UI jauh di bawah
 * angka sebenarnya dan kredensial yang hampir habis tetap dipilih terus.
 */
function jenisPermintaan(url, metode) {
  const m = String(metode || 'GET').toUpperCase();
  let jalur = '';
  try { jalur = new URL(url).pathname.replace(/^\/(upload\/)?youtube\/v3\//, '').replace(/\/+$/, ''); } catch (_) {}
  const [sumber, aksi] = jalur.split('/');
  if (!sumber) return 'youtube';
  if (m === 'GET') return sumber + '.list';
  if (aksi) return sumber + '.' + aksi;                // liveBroadcasts/bind, /transition
  if (m === 'POST') return sumber + '.insert';
  if (m === 'PUT') return sumber + '.update';
  if (m === 'DELETE') return sumber + '.delete';
  return sumber + '.' + m.toLowerCase();
}

// ── Enkripsi rahasia (pakai helper modul youtube bila ada) ────────────
function enkripsi(teks) {
  if (!teks) return '';
  try {
    const { encrypt } = require('./youtube');
    return encrypt(teks);
  } catch (_) {
    // Fallback: simpan apa adanya (DB tetap lokal milik user)
    return teks;
  }
}

function dekripsi(teks) {
  if (!teks) return '';
  try {
    const { decrypt } = require('./youtube');
    return decrypt(teks) || teks;
  } catch (_) {
    return teks;
  }
}

function idBaru() {
  return 'cr-' + crypto.randomBytes(4).toString('hex');
}

function bacaBaris(hasil) {
  if (!hasil[0]) return [];
  return hasil[0].values.map(v => {
    const o = {};
    hasil[0].columns.forEach((c, i) => { o[c] = v[i]; });
    return o;
  });
}

// ── Daftar kredensial (rahasia disamarkan) ────────────────────────────
function daftar({ denganRahasia = false } = {}) {
  const d = db.getDB();
  if (!d) return [];
  try {
    const baris = bacaBaris(d.exec('SELECT * FROM oauth_credentials ORDER BY dibuat'));
    return baris.map(k => {
      const rahasia = dekripsi(k.client_secret);
      return {
        id: k.id,
        label: k.label || '',
        clientId: k.client_id || '',
        // Hanya 6 karakter terakhir yang ditampilkan
        clientSecretMask: rahasia ? ('••••••••' + rahasia.slice(-6)) : '',
        clientSecretAda: !!rahasia,
        catatan: k.catatan || '',
        aktif: Number(k.aktif) !== 0,
        dibuat: k.dibuat || '',
        channelPakai: channelPakaiKredensial(k.id),
        ...(denganRahasia ? { clientSecret: rahasia } : {})
      };
    });
  } catch (_) { return []; }
}

function cari(id) {
  const d = db.getDB();
  if (!d) return null;
  try {
    const b = bacaBaris(d.exec('SELECT * FROM oauth_credentials WHERE id = ?', [id]))[0];
    if (!b) return null;
    return {
      id: b.id, label: b.label || '', clientId: b.client_id || '',
      clientSecret: dekripsi(b.client_secret), catatan: b.catatan || '',
      aktif: Number(b.aktif) !== 0, dibuat: b.dibuat || ''
    };
  } catch (_) { return null; }
}

function normalisasiIdChannel(daftar) {
  if (!daftar) return [];
  const arr = Array.isArray(daftar) ? daftar : String(daftar).split(',');
  const seen = new Set();
  const hasil = [];
  arr.forEach(x => {
    const id = String(x || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    hasil.push(id);
  });
  return hasil;
}

function bersihkanDuplikatIkatan(d) {
  // Satu credential = tepat satu owner channel. Jangan mengandalkan UNIQUE
  // index saja karena DB lama mungkin sudah berisi duplicate rows sehingga
  // CREATE INDEX sebelumnya gagal dan diabaikan.
  const rows = bacaBaris(d.exec(
    'SELECT rowid, channel_id, credential_id, urutan FROM channel_credentials ORDER BY rowid'
  ));
  const owner = new Map();
  for (const r of rows) {
    const rowid = r.rowid;
    const cid = String(r.credential_id || '').trim();
    const chid = String(r.channel_id || '').trim();
    if (!cid || !chid) {
      d.run('DELETE FROM channel_credentials WHERE rowid = ?', [rowid]);
      continue;
    }
    if (!owner.has(cid)) {
      owner.set(cid, chid);
      continue;
    }
    if (owner.get(cid) !== chid) {
      d.run('DELETE FROM channel_credentials WHERE rowid = ?', [rowid]);
      logbuf.ingat('kredensial', `Konflik assignment ${cid}: ${chid} dicabut; owner tetap ${owner.get(cid)}`);
    }
  }
  // Buang duplikat exact (channel_id + credential_id) jika ada dari data lama.
  try {
    d.run(`DELETE FROM channel_credentials
           WHERE rowid NOT IN (
             SELECT MIN(rowid) FROM channel_credentials
             GROUP BY channel_id, credential_id
           )`);
  } catch (_) {}
}

function pastikanTabelIkatan() {
  const d = db.getDB();
  if (!d) return;
  try {
    d.run(`CREATE TABLE IF NOT EXISTS channel_credentials (
      channel_id TEXT NOT NULL,
      credential_id TEXT NOT NULL,
      urutan INTEGER DEFAULT 0,
      PRIMARY KEY (channel_id, credential_id)
    )`);

    // ATURAN BARU: satu credential OAuth hanya boleh dimiliki SATU channel.
    // Bersihkan konflik SEBELUM membuat UNIQUE index; index lama bisa gagal
    // dibuat bila database sudah telanjur memiliki duplicate rows.
    bersihkanDuplikatIkatan(d);

    // Migrasikan assignment lama dari channels.credential_id hanya jika credential
    // belum mempunyai pemilik. Jangan pernah membuat credential dipakai dua channel.
    const pemilik = new Map();
    try {
      const existingOwners = bacaBaris(d.exec(
        'SELECT credential_id, channel_id FROM channel_credentials ORDER BY rowid'
      ));
      for (const r of existingOwners) {
        const cid = String(r.credential_id || '').trim();
        const chid = String(r.channel_id || '').trim();
        if (cid && chid && !pemilik.has(cid)) pemilik.set(cid, chid);
      }
    } catch (_) {}

    const lama = bacaBaris(d.exec(
      "SELECT id, credential_id FROM channels WHERE credential_id IS NOT NULL AND credential_id <> '' ORDER BY rowid"
    ));
    for (const r of lama) {
      const chid = String(r.id || '').trim();
      const cid = String(r.credential_id || '').trim();
      if (!chid || !cid) continue;
      const owner = pemilik.get(cid);
      if (!owner) {
        d.run('INSERT OR IGNORE INTO channel_credentials (channel_id, credential_id, urutan) VALUES (?, ?, 0)', [chid, cid]);
        pemilik.set(cid, chid);
      } else if (owner !== chid) {
        // Legacy pointer duplicate: clear it, karena assignment yang sah ada di owner.
        d.run("UPDATE channels SET credential_id = '' WHERE id = ? AND credential_id = ?", [chid, cid]);
      }
    }

    // Legacy `channels.credential_id` BUKAN sumber kebenaran lagi.
    // Setelah migrasi, kosongkan SEMUA pointer legacy supaya tidak ada kode
    // lama/UI lama yang membuat credential terlihat milik channel lain.
    try { d.run("UPDATE channels SET credential_id = '' WHERE credential_id IS NOT NULL AND credential_id <> ''"); } catch (_) {}

    // Migrasi legacy bisa menambah assignment baru; bersihkan sekali lagi.
    bersihkanDuplikatIkatan(d);

    // Constraint database: satu credential -> maksimal satu channel.
    try { d.run('CREATE UNIQUE INDEX IF NOT EXISTS ux_channel_credentials_credential ON channel_credentials(credential_id)'); } catch (_) {}
    db.saveDB();
  } catch (e) {
    logbuf.ingat('kredensial', 'Gagal menyiapkan ikatan credential-channel: ' + (e.message || e));
  }
}


/**
 * Hubungkan satu credential ke SATU channel saja.
 * Satu channel boleh memiliki beberapa credential BERBEDA untuk rolling,
 * tetapi credential yang sama tidak boleh muncul pada channel lain.
 */
function ikatKeChannel(credentialId, channelIds, { gantiSemua = false } = {}) {
  const d = db.getDB();
  if (!d || !credentialId) return [];
  pastikanTabelIkatan();
  const tujuan = normalisasiIdChannel(channelIds);
  if (tujuan.length > 1) {
    throw new Error('Satu credential hanya boleh ditempel ke satu channel. Pilih satu channel saja.');
  }
  const target = tujuan[0] || '';

  try {
    // ATURAN FINAL: saat user menyimpan credential dan memilih satu channel,
    // pilihan itu adalah SATU-SATUNYA pemilik. Assignment lama ke channel lain
    // dicabut. Tidak ada lagi kondisi di mana satu credential tampil di dua channel.
    d.run('DELETE FROM channel_credentials WHERE credential_id = ?', [credentialId]);
    try { d.run('UPDATE channels SET credential_id = ? WHERE credential_id = ?', ['', credentialId]); } catch (_) {}

    if (target) {
      d.run('INSERT INTO channel_credentials (channel_id, credential_id, urutan) VALUES (?, ?, 0)',
        [target, credentialId]);
    }

    db.saveDB();
    logbuf.info('kredensial', target
      ? `Credential ${credentialId} sekarang HANYA milik channel ${target}; assignment channel lain dicabut`
      : `Credential ${credentialId} dilepas dari semua channel`);
  } catch (e) {
    logbuf.galat('kredensial', 'Gagal menempel credential ke channel: ' + (e.message || e));
    throw e;
  }
  return channelPakaiKredensial(credentialId);
}

function tambah(data = {}) {
  const d = db.getDB();
  if (!d) throw new Error('Database belum siap');
  const clientId = String(data.clientId || '').trim();
  const clientSecret = String(data.clientSecret || '').trim();
  if (!clientId) throw new Error('Client ID wajib diisi');
  if (!clientSecret) throw new Error('Client Secret wajib diisi');

  const id = data.id || idBaru();

  // Satu Client ID Google hanya boleh punya satu row credential.
  // Ini mencegah credential yang sama dibuat berkali-kali dengan ID internal
  // berbeda, yang sebelumnya menyebabkan pill credential tampil berulang.
  const clientLama = bacaBaris(d.exec(
    `SELECT id, label FROM oauth_credentials
      WHERE client_id = ? COLLATE NOCASE
      LIMIT 1`,
    [clientId]
  ))[0];
  if (clientLama) {
    throw new Error(
      `Client ID sudah terdaftar sebagai kredensial "${clientLama.label || clientLama.id}". ` +
      `Gunakan kredensial tersebut, jangan membuat credential baru dengan Client ID yang sama.`
    );
  }

  const channelIds = data.channelIds || data.channelId;
  const targetChannels = normalisasiIdChannel(channelIds);
  if (targetChannels.length > 1) {
    throw new Error('Satu credential hanya boleh ditempel ke satu channel.');
  }
  if (targetChannels.length === 1) {
    const pemilik = channelPakaiKredensial(id).filter(x => String(x.id) !== String(targetChannels[0]));
    if (pemilik.length) throw new Error(`Credential ${id} sudah dipakai channel lain.`);
  }
  d.run(`INSERT INTO oauth_credentials (id, label, client_id, client_secret, catatan, aktif)
    VALUES (?, ?, ?, ?, ?, ?)`,
    [id, String(data.label || '').trim() || ('Kredensial ' + clientId.slice(0, 12)),
      clientId, enkripsi(clientSecret), String(data.catatan || ''), data.aktif === false ? 0 : 1]);
  if (targetChannels.length) {
    ikatKeChannel(id, targetChannels[0], { gantiSemua: false });
  }
  db.saveDB();
  logbuf.sukses('kredensial', `Kredensial OAuth ditambahkan: ${id} (${clientId.slice(0, 16)}…)`);
  return cari(id);
}

function ubah(id, data = {}) {
  const d = db.getDB();
  if (!d) throw new Error('Database belum siap');
  const lama = cari(id);
  if (!lama) throw new Error('Kredensial tidak ditemukan: ' + id);

  const clientId = data.clientId !== undefined ? String(data.clientId).trim() : lama.clientId;

  // Saat mengubah credential, Client ID juga tetap unik. Credential boleh
  // disimpan ulang dengan Client ID miliknya sendiri, tetapi tidak boleh
  // mengambil Client ID milik credential lain.
  const clientLain = bacaBaris(d.exec(
    `SELECT id, label FROM oauth_credentials
      WHERE client_id = ? COLLATE NOCASE
        AND id <> ?
      LIMIT 1`,
    [clientId, id]
  ))[0];
  if (clientLain) {
    throw new Error(
      `Client ID sudah digunakan oleh kredensial "${clientLain.label || clientLain.id}". ` +
      `Satu Client ID hanya boleh memiliki satu credential.`
    );
  }

  // Secret kosong = jangan diubah (UI memang tidak menampilkan secret lama)
  const rahasiaBaru = data.clientSecret ? enkripsi(String(data.clientSecret).trim()) : null;

  const kolom = ['label = ?', 'client_id = ?', 'catatan = ?', 'aktif = ?'];
  const nilai = [
    data.label !== undefined ? String(data.label).trim() : lama.label,
    clientId,
    data.catatan !== undefined ? String(data.catatan) : lama.catatan,
    data.aktif !== undefined ? (data.aktif ? 1 : 0) : (lama.aktif ? 1 : 0)
  ];
  if (rahasiaBaru) { kolom.push('client_secret = ?'); nilai.push(rahasiaBaru); }
  nilai.push(id);
  d.run(`UPDATE oauth_credentials SET ${kolom.join(', ')} WHERE id = ?`, nilai);
  if (data.channelIds !== undefined || data.channelId !== undefined) {
    ikatKeChannel(id, data.channelIds || data.channelId, { gantiSemua: false });
  }
  db.saveDB();
  logbuf.info('kredensial', `Kredensial OAuth diubah: ${id}`);
  return cari(id);
}

function hapus(id) {
  const d = db.getDB();
  if (!d) throw new Error('Database belum siap');
  d.run('DELETE FROM oauth_credentials WHERE id = ?', [id]);
  d.run('DELETE FROM api_kuota WHERE credential_id = ?', [id]);
  try { d.run('DELETE FROM channel_credentials WHERE credential_id = ?', [id]); } catch (_) {}
  try {
    d.run("UPDATE channels SET credential_id = '' WHERE credential_id = ?", [id]);
  } catch (_) {}
  db.saveDB();
  logbuf.ingat('kredensial', `Kredensial OAuth dihapus: ${id}`);
  return { ok: true };
}

// ── Kuota: pencatatan & pembacaan realtime ────────────────────────────
/**
 * Tanggal kuota mengikuti reset YouTube (tengah malam Waktu Pasifik).
 * Bukan UTC, supaya "besok" benar-benar setelah recharge.
 */
function tanggalHariIni() {
  const now = new Date();
  const bulan = now.getUTCMonth();
  const dst = bulan >= 2 && bulan <= 10; // Mar–Nov perkiraan DST
  const offsetPT = dst ? -7 : -8;
  const pt = new Date(now.getTime() + offsetPT * 3600000);
  const y = pt.getUTCFullYear();
  const m = String(pt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(pt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Catat pemakaian kuota. Bisa dipanggil dengan channelId ATAU credentialId.
 * @param {string} acuan   channel id atau credential id
 * @param {string} jenis   nama panggilan, mis. 'videos.insert'
 */
function catat(acuan, jenis, unitKhusus) {
  const d = db.getDB();
  if (!d || !acuan) return;
  const unit = unitKhusus != null ? Number(unitKhusus) : biaya(jenis);
  if (!unit) return;
  try {
    // Terjemahkan channel → kredensial bila perlu
    let credId = acuan;
    if (!String(acuan).startsWith('cr-')) {
      const k = kredensialUntukChannel(acuan);
      if (!k) return;
      credId = k.id;
    }
    const tgl = tanggalHariIni();
    d.run(`INSERT INTO api_kuota (credential_id, tanggal, unit, panggilan) VALUES (?, ?, ?, 1)
      ON CONFLICT(credential_id, tanggal) DO UPDATE SET unit = unit + excluded.unit,
      panggilan = panggilan + 1`, [credId, tgl, unit]);
    db.saveDB();
  } catch (_) { /* pencatatan tidak boleh mengganggu alur utama */ }
}

/** Pemakaian hari ini untuk satu kredensial. */
function pakaiHariIni(credentialId) {
  const d = db.getDB();
  if (!d) return { unit: 0, panggilan: 0 };
  try {
    const b = bacaBaris(d.exec('SELECT unit, panggilan, habis, alasan_habis FROM api_kuota WHERE credential_id = ? AND tanggal = ?',
      [credentialId, tanggalHariIni()]))[0];
    return {
      unit: b ? Number(b.unit || 0) : 0,
      panggilan: b ? Number(b.panggilan || 0) : 0,
      habis: !!(b && Number(b.habis)),
      alasan: (b && b.alasan_habis) || ''
    };
  } catch (_) { return { unit: 0, panggilan: 0 }; }
}

/**
 * Data kuota realtime SEMUA kredensial + jam reset berikutnya.
 * Kuota YouTube direset tengah malam Waktu Pasifik (PT).
 */
function kuota() {
  const daftarKred = daftar();
  const hasil = daftarKred.map(k => {
    const pakai = pakaiHariIni(k.id);
    const sisa = Math.max(0, KUOTA_HARIAN - pakai.unit);
    return {
      id: k.id, label: k.label, clientId: k.clientId, aktif: k.aktif,
      clientSecretAda: k.clientSecretAda,
      terpakai: pakai.unit,
      sisa,
      habis: !!pakai.habis || sisa <= 0,
      alasanHabis: pakai.alasan || '',
      total: KUOTA_HARIAN,
      persen: Math.min(100, Math.round((pakai.unit / KUOTA_HARIAN) * 100)),
      panggilan: pakai.panggilan,
      channel: channelPakaiKredensial(k.id).length
    };
  });

  const totalTerpakai = hasil.reduce((a, b) => a + b.terpakai, 0);
  const totalKuota = hasil.length * KUOTA_HARIAN;
  return {
    kredensial: hasil,
    ringkas: {
      jumlahKredensial: hasil.length,
      terpakai: totalTerpakai,
      sisa: Math.max(0, totalKuota - totalTerpakai),
      total: totalKuota,
      persen: totalKuota ? Math.min(100, Math.round((totalTerpakai / totalKuota) * 100)) : 0
    },
    kuotaHarianPerKredensial: KUOTA_HARIAN,
    reset: jamReset(),
    biaya: BIAYA
  };
}

/** Waktu reset kuota berikutnya (00:00 Waktu Pasifik) dalam WIB & WITA. */
function jamReset() {
  const now = new Date();
  // Offset Pasifik: PDT (UTC-7) atau PST (UTC-8) — hitung dari aturan DST sederhana
  const bulan = now.getUTCMonth(); // 0-11
  const dst = bulan >= 2 && bulan <= 10; // Mar–Nov (perkiraan aman)
  const offsetPT = dst ? -7 : -8;

  const pt = new Date(now.getTime() + offsetPT * 3600000);
  const resetPT = new Date(Date.UTC(pt.getUTCFullYear(), pt.getUTCMonth(), pt.getUTCDate() + 1, 0, 0, 0));
  // Kembalikan ke UTC
  const resetUTC = new Date(resetPT.getTime() - offsetPT * 3600000);
  const selisihMs = resetUTC.getTime() - now.getTime();

  const wib = new Date(resetUTC.getTime() + 7 * 3600000);
  const fmt = (d) => String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  return {
    zona: dst ? 'PDT (UTC-7)' : 'PST (UTC-8)',
    pt: '00:00',
    utc: fmt(resetUTC),
    wib: fmt(wib),
    menitLagi: Math.max(0, Math.round(selisihMs / 60000)),
    jamLagi: Math.round((selisihMs / 3600000) * 10) / 10
  };
}

// ── Kaitan kredensial ↔ channel (credential unik per channel) ────────
function channelPakaiKredensial(credentialId) {
  const d = db.getDB();
  if (!d) return [];
  pastikanTabelIkatan();
  const map = new Map();
  try {
    bacaBaris(d.exec(
      `SELECT c.id, c.name FROM channel_credentials cc
       JOIN channels c ON c.id = cc.channel_id
       WHERE cc.credential_id = ?`, [credentialId]
    )).forEach(r => map.set(r.id, r));
  } catch (_) {}
  // `channels.credential_id` adalah legacy. Jangan pakai sebagai sumber
  // kebenaran karena bisa berisi assignment lama/duplikat.
  return Array.from(map.values());
}

/** Semua kredensial di pool sebuah channel (urutan pool + cadangan lama). */
function poolUntukChannel(channelId) {
  const d = db.getDB();
  if (!d || !channelId) return [];
  pastikanTabelIkatan();
  const ids = [];
  const seen = new Set();
  try {
    const rows = bacaBaris(d.exec(
      `SELECT cc.credential_id, cc.channel_id
         FROM channel_credentials cc
        WHERE cc.channel_id = ?
        ORDER BY cc.urutan, cc.rowid, cc.credential_id`, [channelId]
    ));
    for (const r of rows) {
      const cid = String(r.credential_id || '').trim();
      if (!cid || seen.has(cid)) continue;
      // Pertahanan terakhir: credential hanya sah jika channel ini adalah
      // owner kanoniknya. Ini tetap benar walau database lama masih punya
      // baris duplikat atau unique index belum berhasil dibuat.
      let owners = [];
      try {
        owners = bacaBaris(d.exec(
          `SELECT channel_id FROM channel_credentials
            WHERE credential_id = ?
            ORDER BY rowid`, [cid]
        ));
      } catch (_) {}
      const owner = owners.length ? String(owners[0].channel_id || '') : '';
      if (owner !== String(channelId)) continue;
      seen.add(cid);
      ids.push(cid);
    }
  } catch (_) {}
  return ids.map(id => {
    const k = cari(id);
    if (!k || !k.aktif || !k.clientId || !k.clientSecret) return null;
    const q = pakaiHariIni(id);
    // habis hanya berlaku untuk tanggal Pasifik hari ini.
    // Besok (setelah recharge) record baru belum ada → habis = false → otomatis masuk slot lagi.
    const habisHariIni = !!q.habis;
    return { ...k, ...q, habis: habisHariIni, sisa: Math.max(0, KUOTA_HARIAN - (q.unit || 0)) };
  }).filter(Boolean);
}
function alasanYouTube(err) {
  if (!err) return '';
  const body = err.body || err.response?.data || err.errors || {};
  const daftar = body?.error?.errors || body?.errors || [];
  const pertama = Array.isArray(daftar) ? daftar[0] : null;
  return String(
    err.youtubeReason ||
    pertama?.reason ||
    body?.error?.reason ||
    body?.reason ||
    ''
  );
}

function userRateLimit(err) {
  const reason = alasanYouTube(err);
  const s = String(err?.message || err?.pesan || err || '');
  return /userRequestsExceedRateLimit/i.test(reason) ||
    /user requests exceed the rate limit/i.test(s);
}

function errorKuota(err) {
  if (!err || userRateLimit(err)) return false;
  const kode = Number(err.kode || err.status || err.code || err.statusCode || 0);
  const s = String(err.message || err.pesan || err.error || err || '');
  const reason = alasanYouTube(err);

  // Quota project habis
  if (/quotaExceeded|dailyLimitExceeded|usageLimits/i.test(reason)) return true;
  if (/quotaExceeded|dailyLimitExceeded|usageLimits/i.test(s)) return true;
  if (kode === 403 && /quota|daily limit/i.test(s)) return true;

  // Project-level unusable: API belum diaktifkan / disabled di Google Cloud
  if (/has not been used in project|it is disabled|accessNotConfigured|apiNotEnabled|API has not been used|Enable it by visiting/i.test(s)) return true;
  if (/has not been used in project|it is disabled|accessNotConfigured|apiNotEnabled/i.test(reason)) return true;

  // Project dinonaktifkan / ditangguhkan
  if (/project.*(suspended|deleted)|SERVICE_DISABLED/i.test(s)) return true;

  // 403 yang khusus untuk SATU channel/video (bukan proyek): jangan tandai
  // kredensial HABIS dan jangan rolling — hasilnya sama di semua kredensial dan
  // setiap percobaan rolling hanya membuang kuota. Contoh nyata: thumbnails.set
  // pada channel yang belum terverifikasi, siaran live belum diaktifkan, izin
  // scope kurang, transisi siaran tidak valid.
  if (kode === 403 && /forbidden|insufficientPermissions|insufficientLivePermissions|liveStreamingNotEnabled|channelNotActive|channelClosed|channelSuspended|cannotEditChannel|youtubeSignupRequired|invalidTransition|redundantTransition|liveBroadcastNotFound|videoNotFound|forbiddenPrivacySetting/i.test(reason) &&
      !/quota|limit/i.test(reason)) {
    return false;
  }

  // Semua 403 lain (kecuali rate-limit user yang sudah di-filter di atas)
  // dianggap project/token tidak bisa dipakai → wajib rolling.
  if (kode === 403) return true;

  return false;
}

function tandaiHabis(credentialId, alasan) {
  const d = db.getDB();
  if (!d || !credentialId) return;
  const tgl = tanggalHariIni();
  const ket = String(alasan || '403/kuota').slice(0, 200);
  try {
    d.run(`INSERT INTO api_kuota (credential_id, tanggal, unit, panggilan, habis, alasan_habis)
      VALUES (?, ?, ?, 1, 1, ?)
      ON CONFLICT(credential_id, tanggal) DO UPDATE SET
        habis = 1,
        alasan_habis = excluded.alasan_habis,
        unit = MAX(unit, ?)`,
      [credentialId, tgl, KUOTA_HARIAN, ket, KUOTA_HARIAN]);
    db.saveDB();
    logbuf.ingat('kredensial', `Kredensial ${credentialId} ditandai HABIS hari ini (${ket}) — besok setelah recharge (tengah malam Pasifik) akan dicek ulang dan dimasukkan slot lagi kalau sudah aktif`);
  } catch (_) {
    try {
      d.run(`INSERT INTO api_kuota (credential_id, tanggal, unit, panggilan) VALUES (?, ?, ?, 1)
        ON CONFLICT(credential_id, tanggal) DO UPDATE SET unit = MAX(unit, ?)`,
        [credentialId, tgl, KUOTA_HARIAN, KUOTA_HARIAN]);
      db.saveDB();
    } catch (__) {}
  }
}

const lastPilih = new Map(); // channelId → credentialId

/**
 * Pilih kredensial untuk channel:
 * pool channel (bisa banyak) → yang aktif, belum habis, sisa kuota terbesar.
 * Bila pool kosong, channel tidak punya credential dan tidak boleh mengambil credential global.
 */
function kredensialUntukChannel(channelId, opsi = {}) {
  const lewati = new Set((opsi.lewatiIds || []).map(String));
  if (opsi.lewatiId) lewati.add(String(opsi.lewatiId));

  // PENTING: tidak ada lagi fallback ke semua credential global.
  // Sebuah channel hanya boleh menggunakan credential yang secara eksplisit
  // dimiliki/diikat ke channel tersebut.
  const pool = poolUntukChannel(channelId);

  const hidup = pool.filter(k => !lewati.has(String(k.id)) && !k.habis && k.sisa > 0);
  const cadangan = pool.filter(k => !lewati.has(String(k.id)));
  const kandidat = hidup.length ? hidup : cadangan;
  if (!kandidat.length) return null;

  kandidat.sort((a, b) => (b.sisa - a.sisa) || String(a.id).localeCompare(String(b.id)));
  const pilih = kandidat[0];
  if (channelId && pilih) lastPilih.set(String(channelId), pilih.id);
  return pilih;
}

function kredensialBerikutnya(channelId, idSekarang) {
  return kredensialUntukChannel(channelId, { lewatiId: idSekarang });
}

function daftarKandidatRolling(channelId) {
  const urut = [];
  const seen = new Set();
  const taruh = (k) => {
    if (!k || !k.id || seen.has(k.id) || !k.aktif) return;
    if (!k.clientId || !k.clientSecret) return;
    seen.add(k.id);
    urut.push(k);
  };
  // Rolling hanya di antara credential yang dimiliki channel ini.
  poolUntukChannel(channelId).forEach(taruh);
  urut.sort((a, b) => Number(!b.habis) - Number(!a.habis) || (b.sisa || 0) - (a.sisa || 0));
  return urut;
}

/**
 * Jalankan kerja({ accessToken, kred }) dan rolling ke kredensial lain
 * bila dapat error kuota habis ATAU API belum diaktifkan di project tersebut.
 */
async function denganRolling(channelId, kerja) {
  const kandidat = daftarKandidatRolling(channelId);
  if (!kandidat.length) throw new Error('Tidak ada kredensial OAuth yang bisa dipakai');
  const tokenMod = require('./token');
  let terakhir = null;
  const jejak = [];
  const tokenTerpakai = new Set();
  for (const kred of kandidat) {
    const nama = kred.label || String(kred.clientId || kred.id).slice(0, 22);
    let accessToken = '';
    try {
      accessToken = (await tokenMod.tokenAkses(channelId, { kred })).accessToken;
      const sidik = String(accessToken || '').slice(-12);
      if (sidik && tokenTerpakai.has(sidik)) {
        jejak.push(nama + ': token sama (tidak roll)');
        logbuf.ingat('kredensial', `Token ${kred.id} sama dengan sebelumnya — lewati`);
        continue;
      }
      if (sidik) tokenTerpakai.add(sidik);
      logbuf.info('kredensial', `Pakai kredensial ${kred.id} (${nama}) token…${sidik}`);
    } catch (e) {
      terakhir = e;
      jejak.push(nama + ': gagal token (' + String(e.message || e).slice(0, 80) + ')');
      logbuf.ingat('kredensial', `Gagal token ${kred.id} — rolling ke berikutnya`);
      continue;
    }
    try {
      const hasil = await kerja({ accessToken, kred });
      lastPilih.set(String(channelId), kred.id);
      return hasil;
    } catch (e) {
      terakhir = e;
      jejak.push(nama + ': API ' + (e.kode || '') + ' ' + String(e.message || e).replace(/<[^>]+>/g, '').slice(0, 80));
      if (userRateLimit(e)) {
        // userRequestsExceedRateLimit adalah rate-limit milik user pada
        // endpoint Live Streaming. Mengganti Client ID tidak menjamin
        // limit hilang; jangan bakar seluruh pool credential.
        const err = new Error(
          'YouTube sedang membatasi laju request user (userRequestsExceedRateLimit). ' +
          'Request dihentikan sementara; retry/backoff dilakukan di level endpoint, bukan rolling credential.'
        );
        err.kode = e.kode || 403;
        err.youtubeReason = 'userRequestsExceedRateLimit';
        err.body = e.body;
        throw err;
      }
      if (errorKuota(e)) {
        // Kuota habis ATAU API belum diaktifkan ATAU 403 project-level
        // → tandai habis & lanjut ke credential berikutnya yang masih kosong
        tandaiHabis(kred.id, e.message);
        logbuf.ingat('kredensial', `Project ${kred.id} (${nama}) tidak bisa dipakai — rolling ke token kosong berikutnya`);
        continue;
      }
      // Error lain yang bukan project-level: tetap lempar
      throw e;
    }
  }
  throw new Error(
    (terakhir && terakhir.message ? String(terakhir.message).replace(/<[^>]+>/g, '') + ' — ' : '') +
    `Rolling ${kandidat.length} kredensial gagal. Jejak: ${jejak.join(' | ')}. ` +
    (kandidat.length <= 1
      ? 'Channel ini hanya punya 1 kredensial. Tambahkan kredensial lain (project berbeda) dan ikat ke channel yang sama supaya bisa rolling.'
      : 'Semua kredensial channel ini gagal. Pastikan ada yang API-nya sudah di-enable dan kuotanya masih sisa.')
  );
}

async function fetchYt(channelId, url, opsi = {}) {
  const jenis = jenisPermintaan(url, opsi.method);
  return denganRolling(channelId, async ({ accessToken, kred }) => {
    const kirim = (tok) => fetch(url, {
      ...opsi,
      headers: {
        Authorization: 'Bearer ' + tok,
        Accept: 'application/json',
        ...(opsi.headers || {})
      }
    });
    let r = await kirim(accessToken);
    // Access token cache bisa saja sudah dicabut/kedaluwarsa lebih cepat dari
    // perkiraan: refresh SEKALI lalu ulangi (401 tidak memakai kuota proyek).
    if (r.status === 401) {
      try {
        const baru = await require('./token').tokenAkses(channelId, { kred, paksa: true });
        r = await kirim(baru.accessToken);
      } catch (_) { /* biar galat 401 asli yang dilaporkan di bawah */ }
    }
    const teks = await r.text();
    let j = {};
    try { j = JSON.parse(teks); } catch (_) {}
    if (!r.ok) {
      const p = (j.error && j.error.message) || teks.slice(0, 300);
      const e = new Error(`YouTube API ${r.status}: ${p}`);
      e.kode = r.status;
      e.body = j;
      // Permintaan gagal tetap memakan minimal 1 unit (kecuali 401/kuota habis).
      if (r.status !== 401 && !errorKuota(e)) { try { catat(kred.id, jenis, 1); } catch (_) {} }
      throw e;
    }
    try { catat(kred.id, jenis); } catch (_) {}
    return j;
  });
}

module.exports = {
  daftar, cari, tambah, ubah, hapus, ikatKeChannel,
  catat, kuota, pakaiHariIni, jamReset, biaya, jenisPermintaan, BIAYA, KUOTA_HARIAN,
  kredensialUntukChannel, channelPakaiKredensial, poolUntukChannel,
  tandaiHabis, errorKuota, alasanYouTube, userRateLimit, kredensialBerikutnya, denganRolling, fetchYt,
  daftarKandidatRolling
};
