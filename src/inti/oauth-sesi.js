// ═══════════════════════════════════════════
//  Sesi OAuth "browser milik user" — versi WEB
//
//  MASALAH YANG DIPERBAIKI
//  Versi desktop membuka halaman izin Google DI KOMPUTER SERVER (profil
//  Chrome per channel, atau xdg-open). Begitu aplikasi dipasang di VPS
//  tanpa Chrome, alur itu selalu gagal:
//     "Gagal buka profil <nama>: Chrome/Edge/Brave tidak ditemukan
//      di komputer ini — pakai browser sistem"
//  Padahal yang sedang memakai panel adalah BROWSER USER (di PC-nya),
//  dan di browser itulah akun Google channel sudah login.
//
//  SOLUSI
//  Server tidak lagi membuka browser apa pun. Server hanya menyiapkan
//  URL izin Google + menyimpan sesi sementara (dengan `state` acak),
//  lalu UI yang membukanya di tab browser user. Kode otorisasi kembali
//  lewat salah satu dari dua mode:
//
//    • "otomatis" → Google mengembalikan ke <origin>/oauth2callback
//                   (rute publik di server.js). Butuh OAuth client tipe
//                   **Web application** dengan redirect URI itu terdaftar.
//    • "salin"    → Google mengembalikan ke http://localhost:<port>
//                   (cocok untuk tipe **Desktop app**). Tab itu gagal
//                   terbuka karena "localhost" itu PC user, jadi user
//                   menyalin URL-nya lalu menempelkannya di panel.
//
//  Dua-duanya membuat izin Google memakai sesi login yang SUDAH ADA di
//  browser user — tidak perlu login ulang.
// ═══════════════════════════════════════════
'use strict';

const crypto = require('crypto');
const { getOAuth2Client, getAuthUrl, exchangeCodeForTokens, decrypt } = require('./youtube');
const { getDB, saveDB, addProcessLog } = require('./db');
const { loadChannel, saveChannelTokens } = require('./queue');
const profil = require('./profil');
const kredensial = require('./kredensial');
const logbuf = require('./logbuf');

const SESI = new Map();                 // state → sesi
const UMUR_SESI_MS = 15 * 60 * 1000;    // 15 menit
const PORT_SALIN = 8099;                // port tetap untuk mode "salin"

// Client ID OAuth biasanya diawali nomor project Google Cloud. Ini BUKAN
// quota yang bisa dihitung dari Gmail; hanya fingerprint untuk memastikan
// user melihat project yang benar saat login.
function projectFingerprint(clientId) {
  const m = String(clientId || '').match(/^(\d+)-/);
  return m ? m[1] : '';
}

/** Ambil Client ID/Secret channel, dengan cadangan dari menu Setting. */
function ambilKredensial(channel) {
  // Sumber kebenaran HANYA assignment channel_credentials. Jangan pernah
  // membaca channels.credential_id karena kolom itu legacy dan dapat membuat
  // satu credential terlihat milik dua channel.
  const kred = kredensial.kredensialUntukChannel(channel.id);
  if (kred) return { clientId: kred.clientId, clientSecret: kred.clientSecret, kredId: kred.id, kredLabel: kred.label || '' };
  return { clientId: '', clientSecret: '', kredId: '', kredLabel: '' };
}

/**
 * Menyiapkan sesi login Google.
 *
 * @param {object} opsi
 * @param {string} opsi.channelId  id channel
 * @param {string} opsi.origin     asal panel dari browser (mis. https://studio.domainanda.com)
 * @param {string} opsi.mode       'otomatis' | 'salin'
 * @returns {{state:string, authUrl:string, redirectUri:string, mode:string}}
 */
function mulai({ channelId, origin, mode, credentialId }) {
  const channel = loadChannel(channelId);
  if (!channel) throw new Error('Channel tidak ditemukan');

  let { clientId, clientSecret, kredId } = ambilKredensial(channel);
  let kredLabel = '';
  if (credentialId) {
    const k = kredensial.cari(credentialId);
    if (!k || !k.clientId || !k.clientSecret) {
      throw new Error('Kredensial ' + credentialId + ' tidak ditemukan / tidak lengkap');
    }
    const pemilik = kredensial.channelPakaiKredensial(k.id);
    if (!pemilik.some(x => String(x.id) === String(channelId))) {
      throw new Error(`Credential ${k.label || k.id} bukan milik channel ini. Pilih credential channel ini terlebih dahulu.`);
    }
    clientId = k.clientId;
    clientSecret = k.clientSecret;
    kredId = k.id;
    kredLabel = k.label || '';
  }
  if (!clientId || !clientSecret) {
    throw new Error('Belum ada Client ID / Client Secret. Isi dulu di menu Setting → Kredensial OAuth.');
  }

  const modeAkhir = (mode === 'otomatis') ? 'otomatis' : 'salin';
  const asal = String(origin || '').replace(/\/+$/, '');
  const redirectUri = (modeAkhir === 'otomatis')
    ? `${asal}/oauth2callback`
    : `http://localhost:${PORT_SALIN}`;

  // `state` acak — rute callback publik, jadi tidak boleh bisa ditebak.
  const state = 'ch' + String(channelId).replace(/[^a-z0-9]/gi, '') + '_' +
    crypto.randomBytes(16).toString('hex');

  const oauth2Client = getOAuth2Client(clientId, clientSecret, redirectUri);
  const authUrl = getAuthUrl(oauth2Client, state, redirectUri);

  // Sesi lama untuk channel yang sama JANGAN dihapus — kalau user sudah
  // membuka tab izin Google lalu mengganti mode, tab yang sudah terbuka
  // harus tetap bisa diselesaikan. Cukup batasi jumlah sesi yang aktif
  // (sesi kedaluwarsa dibersihkan berkala oleh bersihkan()).
  const MAKS_SESI = 40;
  if (SESI.size >= MAKS_SESI) {
    const urut = [...SESI.entries()].sort((a, b) => a[1].mulai - b[1].mulai);
    for (const [k] of urut.slice(0, SESI.size - MAKS_SESI + 1)) SESI.delete(k);
  }

  const sesi = {
    state, channelId,
    channelName: channel.name,
    clientId, clientSecret, kredId, kredLabel,
    projectFingerprint: projectFingerprint(clientId),
    redirectUri, mode: modeAkhir,
    mulai: Date.now(), selesai: false, galat: '', hasil: null
  };
  SESI.set(state, sesi);
  return { state, authUrl, redirectUri, mode: modeAkhir, credentialId: kredId, credentialLabel: kredLabel, clientId, projectFingerprint: projectFingerprint(clientId) };
}

/** Menandai sesi gagal (mis. user menolak izin di layar Google). */
function gagal(state, pesan) {
  const sesi = SESI.get(state);
  if (!sesi || sesi.selesai) return;
  const raw = String(pesan || 'dibatalkan');
  const quota = /quotaExceeded|dailyLimitExceeded|userRequestsExceedRateLimit|exceeded your quota/i.test(raw);
  sesi.galat = quota
    ? `Google menolak otorisasi sebelum token diterbitkan karena quota YouTube project OAuth ini tidak tersedia/terlampaui. Gmail baru tidak mengubah quota project. Credential: ${sesi.kredLabel || sesi.kredId || '-'}; Client ID: ${sesi.clientId || '-'}; Project fingerprint: ${sesi.projectFingerprint || 'tidak terbaca'}. Periksa YouTube Data API v3 + Quotas pada Google Cloud project tersebut.`
    : raw;
  sesi.galatKode = quota ? 'quotaExceeded' : '';
  sesi.selesai = false;
  logbuf.galat('oauth', `Login Google dibatalkan/gagal (${sesi.channelName}): ${sesi.galat}`);
}

/**
 * Menukar kode otorisasi menjadi token, lalu menyimpannya.
 * Dipanggil dari rute publik /oauth2callback maupun dari tempel-URL di panel.
 *
 * @returns {Promise<object>} hasil ringkas untuk ditampilkan di UI
 */
async function selesaikan(state, code) {
  const sesi = SESI.get(state);
  if (!sesi) {
    throw new Error('Sesi login tidak ditemukan atau sudah kedaluwarsa. Ulangi dari tombol Login Google.');
  }
  if (sesi.selesai) return sesi.hasil;
  if (!code) throw new Error('Kode otorisasi kosong');

  const oauth2Client = getOAuth2Client(sesi.clientId, sesi.clientSecret, sesi.redirectUri);
  const tokens = await exchangeCodeForTokens(oauth2Client, code, sesi.redirectUri);
  oauth2Client.setCredentials(tokens);

  // PENTING: LOGIN GOOGLE TIDAK BOLEH MEMANGGIL YouTube Data API.
  // Credential = OAuth Client ID/Secret (aplikasi). Gmail = akun Google/channel
  // yang sedang diberi izin. channels.list(mine=true) menghabiskan quota dan
  // tidak diperlukan untuk menyimpan token OAuth. Dulu lookup ini dijalankan
  // tepat setelah consent sehingga quotaExceeded membuat login Gmail terlihat
  // gagal. Sekarang token disimpan dahulu; sinkronisasi channel dilakukan
  // terpisah setelah login.
  const channelInfo = { id: '', name: '', thumbnail: '', subscriberCount: 0, videoCount: 0 };
  let metadataTertunda = true;
  let metadataError = 'Lookup channel ditunda agar proses login tidak memakai quota YouTube.';

  // Ambil email akun Google dari UserInfo endpoint (bukan YouTube Data API).
  // Ini hanya untuk identitas akun yang baru saja dipilih di Google.
  let emailGoogle = '';
  try {
    const info = await oauth2Client.request({
      url: 'https://openidconnect.googleapis.com/v1/userinfo'
    });
    emailGoogle = String(info?.data?.email || '').trim();
  } catch (e) {
    // Email hanya metadata; kegagalan endpoint ini tidak boleh membatalkan login.
    logbuf.ingat('oauth', `UserInfo Google tidak tersedia: ${e.message || e}`);
  }

  // Simpan token SEBELUM metadata channel. Ini adalah titik sukses OAuth yang
  // sebenarnya: Google sudah menerbitkan token untuk Gmail yang dipilih.
  saveChannelTokens(sesi.channelId, tokens, '', '', sesi.kredId);
  try {
    const tokenMod = require('./token');
    tokenMod.simpanToken(sesi.channelId, tokens, {
      youtubeChannelId: '',
      youtubeChannelName: '',
      credentialId: sesi.kredId
    });
  } catch (_) {}

  // Simpan identitas Gmail yang benar-benar dipilih pada OAuth consent.
  try {
    const dbx = getDB();
    dbx.run('UPDATE channels SET google_email = ? WHERE id = ?',
      [emailGoogle || '', sesi.channelId]);
    saveDB();
  } catch (_) {}

  // Catat pemakaian kuota kredensial
  try {
    if (sesi.kredId) kredensial.catat(sesi.kredId, 'channel');
    kredensial.catat(sesi.kredId || 'channel:' + sesi.channelId, 'oauth');
  } catch (_) { /* pencatatan kuota tidak boleh menggagalkan login */ }

  // Profil Chrome adalah metadata lama/opsional; identitas utama sekarang
  // berasal langsung dari OAuth UserInfo.
  let emailProfil = emailGoogle;
  let profilSlug = '';
  try {
    const dbx = getDB();
    const rs = dbx.exec('SELECT slug FROM chrome_profiles WHERE channel_id = ? LIMIT 1', [sesi.channelId]);
    if (rs.length && rs[0].values.length) profilSlug = rs[0].values[0][0] || '';
  } catch (_) {}

  // Identitas channel — kolom yang sama dengan alur OAuth lama.
  // Nilai WAJIB dijamin ada: sql.js melempar "tried to bind a value of an
  // unknown type (undefined)" kalau ada satu saja yang undefined, dan itu
  // terjadi SETELAH user menyetujui izin di Google — kegagalan yang sangat
  // membingungkan. Jadi semua nilai dirapikan dulu.
  const aman = (v, cadangan) => (v === undefined || v === null ? cadangan : v);
  const db = getDB();
  // Jangan menimpa metadata channel lama dengan string kosong hanya karena
  // channels.list sengaja tidak dipanggil saat login.
  try {
    db.run('UPDATE channels SET google_email = ? WHERE id = ?',
      [emailGoogle || '', sesi.channelId]);
    saveDB();
  } catch (_) {}

  // Email Google + kredensial yang dipakai (kolom hasil migrasi db.js).
  // Ditaruh terpisah & dijaga try/catch: kalau kolomnya belum ada,
  // login tetap berhasil — hanya catatan tambahannya yang dilewati.
  try {
    db.run('UPDATE channels SET google_email = ? WHERE id = ?',
      [emailProfil || '', sesi.channelId]);
    saveDB();
  } catch (_) { /* kolom catatan opsional */ }

  sesi.selesai = true;
  sesi.hasil = {
    success: true,
    channelId: sesi.channelId,
    channel: sesi.channelName,
    youtubeChannel: channelInfo,
    metadataTertunda,
    metadataError,
    credentialId: sesi.kredId || '',
    google_email: emailProfil
  };
  addProcessLog('info', 'OAuth', `Connected: ${channelInfo.name} to channel ${sesi.channelName}`);
  logbuf.sukses('oauth', `Channel "${sesi.channelName}" tersambung ke Google (${channelInfo.name})`);
  return sesi.hasil;
}

/** Status sesi — dipakai UI untuk memantau (polling). */
function status(state) {
  const sesi = SESI.get(String(state || ''));
  if (!sesi) return { ada: false, selesai: false, galat: 'Sesi tidak ditemukan (kedaluwarsa?)' };
  return {
    ada: true,
    selesai: sesi.selesai,
    galat: sesi.galat,
    mode: sesi.mode,
    redirectUri: sesi.redirectUri,
    hasil: sesi.hasil,
    credentialId: sesi.kredId,
    credentialLabel: sesi.kredLabel,
    clientId: sesi.clientId,
    projectFingerprint: sesi.projectFingerprint,
    galatKode: sesi.galatKode || ''
  };
}

/** Buang sesi yang sudah kedaluwarsa. */
function bersihkan() {
  const batas = Date.now() - UMUR_SESI_MS;
  for (const [k, v] of SESI) if (v.mulai < batas) SESI.delete(k);
}

const pengatur = setInterval(bersihkan, 5 * 60 * 1000);
if (pengatur.unref) pengatur.unref();

module.exports = { mulai, selesaikan, status, gagal, bersihkan, PORT_SALIN, UMUR_SESI_MS };
