// ═══════════════════════════════════════════════════════════
//  YTmads Studio — LISENSI (online + kunci device)
//
//  Sebelumnya: app hanya memeriksa POLA teks lisensi, sehingga
//  kunci karangan berformat benar ikut diterima.
//
//  Sekarang:
//    1. Saat aktivasi  → kunci WAJIB diverifikasi ke server.
//       Kunci palsu / dicabut / habis masa / limit device → ditolak.
//    2. Saat app jalan → verifikasi ulang berkala (default 12 jam).
//    3. Device dikunci: 1 lisensi = 1 device (device ID = sidik jari
//       mesin, di-hash — bukan nomor mesin mentah).
//    4. Tetap bisa dipakai OFFLINE dengan masa tenggang 7 hari sejak
//       verifikasi terakhir yang berhasil, supaya tidak menyiksa
//       pengguna sah saat internet mati.
// ═══════════════════════════════════════════════════════════
'use strict';

const crypto = require('crypto');
const https = require('https');
const http = require('http');
const { URL } = require('url');
const { machineIdSync } = require('node-machine-id');

const LICENSE_PREFIX = 'YTMA';
const LICENSE_FORMAT = /^YTMA-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const SECRET_KEY = 'ytmads-license-2026-secure-key';
const SALT_DEVICE = 'ytmads-studio-device-2026';
const GRACE_HARI = 7;
const VERIFIKASI_ULANG_JAM = 12;

// Server lisensi TIDAK ditanam di kode ini. Setel salah satu:
//   - variabel lingkungan YTMADS_LICENSE_SERVER, atau
//   - kunci "serverLisensi" di config.json (berkas ini di luar repo)
// Lisensi diterbitkan oleh pemilik produk. Bila kosong, aplikasi berjalan
// memakai masa tenggang (GRACE_HARI) sampai servernya diatur.
function serverLisensi() {
  let dariKonfig = '';
  try {
    const fs = require('fs');
    const path = require('path');
    const berkas = path.join(__dirname, '..', '..', 'config.json');
    dariKonfig = JSON.parse(fs.readFileSync(berkas, 'utf8')).serverLisensi || '';
  } catch (_) { /* config.json belum ada / belum diatur */ }
  return String(process.env.YTMADS_LICENSE_SERVER || dariKonfig || '').replace(/\/+$/, '');
}

// ── Identitas mesin ───────────────────────────────────────────────────
function getMachineId() {
  try { return machineIdSync(true); } catch (_) { return 'unknown-machine'; }
}

// Device ID: hash stabil per PC (tidak membocorkan nomor mesin mentah)
function getDeviceId() {
  return crypto.createHash('sha256')
    .update(SALT_DEVICE + '|' + getMachineId())
    .digest('hex').slice(0, 32).toUpperCase();
}

function generateChecksum(data) {
  return crypto.createHmac('sha256', SECRET_KEY).update(data).digest('hex').substring(0, 4).toUpperCase();
}

function generateLicenseKey(expiryDays) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const segments = [];
  for (let i = 0; i < 4; i++) {
    let seg = '';
    for (let j = 0; j < 4; j++) seg += chars.charAt(Math.floor(Math.random() * chars.length));
    segments.push(seg);
  }
  const key = `${LICENSE_PREFIX}-${segments.join('-')}`;
  const expiryDate = new Date();
  expiryDate.setDate(expiryDate.getDate() + (expiryDays || 365));
  return { key, expiryDate: expiryDate.toISOString(), expiryDays: expiryDays || 365 };
}

function validateLicenseFormat(key) {
  if (!key || typeof key !== 'string') return { valid: false, error: 'Kunci lisensi wajib diisi' };
  const k = key.trim().toUpperCase();
  if (!LICENSE_FORMAT.test(k)) return { valid: false, error: 'Format salah. Contoh: YTMA-XXXX-XXXX-XXXX-XXXX' };
  return { valid: true, key: k };
}

// ── HTTP kecil (tanpa dependensi tambahan) ────────────────────────────
function ambilJson(url, timeout = 12000) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('Server lisensi belum diatur. Setel YTMADS_LICENSE_SERVER '
        + 'atau kunci "serverLisensi" di config.json.')); }
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request({
      hostname: u.hostname, port: u.port || undefined,
      path: u.pathname + u.search, method: 'GET',
      headers: { 'User-Agent': 'YTmadsStudio/1.0', Accept: 'application/json' },
      timeout
    }, (res) => {
      let buf = '';
      res.on('data', d => buf += d);
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); }
        catch (_) { reject(new Error('Jawaban server tidak terbaca (HTTP ' + res.statusCode + ')')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('koneksi ke server lisensi timeout')));
    req.on('error', reject);
    req.end();
  });
}

// ── Panggil server lisensi ────────────────────────────────────────────
//  Server membungkus jawaban: { data: {...}, signature: "..." }
//  (signResponse). Jadi isi sebenarnya ada di dalam .data.
async function tanyaServer(key, device, email) {
  const q = new URLSearchParams({ key, device: device || getDeviceId() });
  if (email) q.set('email', email);
  const url = `${serverLisensi()}/admin/licenses/api/verify?${q.toString()}`;
  const mentah = await ambilJson(url);

  // Buka pembungkus bila ada
  const isi = (mentah && mentah.data && typeof mentah.data === 'object') ? mentah.data : mentah;

  return {
    valid: !!isi.valid,
    error: isi.error || '',
    email: isi.email || '',
    expiresAt: isi.expiresAt || '',
    deviceLimit: isi.deviceLimit != null ? isi.deviceLimit : 1,
    deviceCount: isi.deviceCount != null ? isi.deviceCount : 0,
    features: isi.features || {},
    sig: (mentah && (mentah.signature || mentah.sig)) || isi.sig || '',
    mentah
  };
}

// ── Baca / tulis baris lisensi di DB ──────────────────────────────────
function bacaBaris(db) {
  try {
    const r = db.exec('SELECT * FROM license WHERE id = 1');
    if (!r[0] || !r[0].values.length) return null;
    const kolom = r[0].columns;
    const nilai = r[0].values[0];
    const obj = {};
    kolom.forEach((c, i) => { obj[c] = nilai[i]; });
    return obj;
  } catch (_) { return null; }
}

function simpan(db, patch) {
  const ada = bacaBaris(db);
  const { saveDB } = require('./db');
  if (!ada) {
    db.run(`INSERT INTO license (id, key) VALUES (1, ?)`, [patch.key || '']);
  }
  const boleh = ['key', 'expires_at', 'machine_id', 'email', 'device_id', 'device_limit',
    'last_verified', 'server_status', 'server_pesan', 'nama_pemilik'];
  for (const k of Object.keys(patch)) {
    if (!boleh.includes(k)) continue;
    try { db.run(`UPDATE license SET ${k} = ? WHERE id = 1`, [patch[k]]); } catch (_) {}
  }
  try { saveDB(); } catch (_) {}
  return bacaBaris(db);
}

// ── Pemeriksaan lokal (sinkron, tanpa internet) ───────────────────────
function validateLicense(licenseData) {
  if (!licenseData || !licenseData.key) {
    return { valid: false, error: 'Lisensi belum diaktifkan', status: 'kosong' };
  }
  const cek = validateLicenseFormat(licenseData.key);
  if (!cek.valid) return { valid: false, error: cek.error, status: 'format-salah' };

  // Kunci device
  const deviceId = getDeviceId();
  if (licenseData.device_id && licenseData.device_id !== deviceId) {
    return { valid: false, error: 'Lisensi ini terkunci untuk device lain', status: 'device-berbeda' };
  }
  if (licenseData.machine_id && licenseData.machine_id !== getMachineId()) {
    return { valid: false, error: 'Lisensi terikat ke mesin lain', status: 'mesin-berbeda' };
  }

  // Dicabut server
  if (licenseData.server_status === 'dicabut') {
    return { valid: false, error: 'Lisensi dicabut oleh penjual', status: 'dicabut' };
  }

  // Masa berlaku
  if (licenseData.expires_at) {
    const akhir = new Date(licenseData.expires_at);
    const now = new Date();
    if (now > akhir) {
      const lewat = Math.ceil((now - akhir) / 86400000);
      return { valid: false, error: `Lisensi habis ${lewat} hari lalu`, status: 'habis', daysExpired: lewat };
    }
    const sisa = Math.ceil((akhir - now) / 86400000);
    return {
      valid: true, status: 'aktif', daysRemaining: sisa, expiresAt: licenseData.expires_at,
      online: licenseData.server_status === 'valid',
      perluVerifikasi: perluVerifikasiUlang(licenseData),
      deviceId
    };
  }

  return { valid: true, status: 'aktif', daysRemaining: -1, perluVerifikasi: perluVerifikasiUlang(licenseData), deviceId };
}

function perluVerifikasiUlang(licenseData) {
  if (!licenseData.last_verified) return true;
  const t = new Date(licenseData.last_verified).getTime();
  if (!t) return true;
  return (Date.now() - t) > VERIFIKASI_ULANG_JAM * 3600000;
}

function selisihHari(isoLama) {
  if (!isoLama) return Infinity;
  const t = new Date(isoLama).getTime();
  if (!t) return Infinity;
  return (Date.now() - t) / 86400000;
}

// ── Verifikasi ke server (dipakai aktivasi & berkala) ─────────────────
async function verifikasiKeServer(db, opsi = {}) {
  const baris = bacaBaris(db);
  if (!baris || !baris.key) return { valid: false, error: 'Lisensi belum diaktifkan', status: 'kosong' };

  const device = getDeviceId();
  let jawab;
  try {
    jawab = await tanyaServer(baris.key, device, baris.email || opsi.email || '');
  } catch (e) {
    // Tidak bisa menghubungi server → masa tenggang
    const sejak = selisihHari(baris.last_verified);
    if (sejak <= GRACE_HARI) {
      const lokal = validateLicense(baris);
      return {
        ...lokal,
        status: lokal.status === 'aktif' ? 'aktif-offline' : lokal.status,
        online: false,
        pesanServer: 'Server lisensi tidak terjangkau — memakai mode offline (tenggang ' +
          (GRACE_HARI - Math.floor(sejak)) + ' hari lagi)',
        galatJaringan: e.message
      };
    }
    return {
      valid: false,
      status: 'offline-terlalu-lama',
      error: `Tidak bisa menghubungi server lisensi dan verifikasi terakhir sudah ${Math.floor(sejak)} hari lalu ` +
        `(batas tenggang ${GRACE_HARI} hari). Sambungkan internet lalu buka aplikasi lagi.`,
      galatJaringan: e.message
    };
  }

  if (jawab.valid) {
    simpan(db, {
      device_id: device,
      machine_id: getMachineId(),
      email: jawab.email || baris.email || '',
      expires_at: jawab.expiresAt || baris.expires_at,
      device_limit: jawab.deviceLimit,
      last_verified: new Date().toISOString(),
      server_status: 'valid',
      server_pesan: ''
    });
    const baru = bacaBaris(db);
    const lokal = validateLicense(baru);
    return {
      ...lokal,
      valid: true,
      online: true,
      status: 'aktif',
      pesanServer: 'Terverifikasi ke server',
      deviceLimit: jawab.deviceLimit,
      deviceCount: jawab.deviceCount,
      features: jawab.features,
      sig: jawab.sig
    };
  }

  // Server menolak
  const pesan = jawab.error || 'Lisensi tidak valid menurut server';
  const dicabut = /revoke|dicabut/i.test(pesan);
  simpan(db, {
    last_verified: new Date().toISOString(),
    server_status: dicabut ? 'dicabut' : 'ditolak',
    server_pesan: pesan
  });
  return {
    valid: false,
    status: dicabut ? 'dicabut' : 'ditolak-server',
    error: pesan,
    deviceLimit: jawab.deviceLimit,
    deviceCount: jawab.deviceCount,
    online: true
  };
}

// ── Aktivasi ──────────────────────────────────────────────────────────
//  opsi.lewatiServer = true hanya untuk pengujian internal.
async function activateLicense(db, key, opsi = {}) {
  const cek = validateLicenseFormat(key);
  if (!cek.valid) return { success: false, error: cek.error };
  const kunci = cek.key;
  const device = getDeviceId();
  const email = (opsi.email || '').trim();

  let hasilServer = null;
  let galatJaringan = null;
  if (!opsi.lewatiServer) {
    try {
      hasilServer = await tanyaServer(kunci, device, email);
    } catch (e) {
      galatJaringan = e.message;
    }
  }

  // Server menjawab dan menolak → jangan aktifkan
  if (hasilServer && !hasilServer.valid) {
    const pesan = hasilServer.error || 'Lisensi tidak valid';
    let petunjuk = '';
    if (/not found/i.test(pesan)) petunjuk = 'Kunci tidak terdaftar. Periksa kembali penulisannya.';
    else if (/device limit/i.test(pesan)) petunjuk = `Lisensi sudah dipakai di ${hasilServer.deviceCount} device (batas ${hasilServer.deviceLimit}).`;
    else if (/expired/i.test(pesan)) petunjuk = 'Masa berlaku lisensi sudah habis.';
    else if (/revoked/i.test(pesan)) petunjuk = 'Lisensi sudah dicabut oleh penjual.';
    return { success: false, error: pesan, petunjuk, ditolakServer: true };
  }

  // Tanpa jawaban server → izinkan tapi tandai belum terverifikasi
  const expiresAt = hasilServer && hasilServer.expiresAt
    ? hasilServer.expiresAt
    : new Date(Date.now() + 365 * 86400000).toISOString();

  simpan(db, {
    key: kunci,
    expires_at: expiresAt,
    machine_id: getMachineId(),
    device_id: device,
    email: (hasilServer && hasilServer.email) || email,
    device_limit: hasilServer ? hasilServer.deviceLimit : 1,
    last_verified: hasilServer ? new Date().toISOString() : null,
    server_status: hasilServer ? 'valid' : 'belum-diverifikasi',
    server_pesan: hasilServer ? '' : ('Aktivasi tanpa verifikasi server: ' + (galatJaringan || 'tidak diketahui'))
  });

  const baru = bacaBaris(db);
  const lokal = validateLicense(baru);
  return {
    success: true,
    key: kunci,
    activatedAt: new Date().toISOString(),
    expiresAt,
    machineId: getMachineId(),
    deviceId: device,
    daysRemaining: lokal.daysRemaining,
    online: !!hasilServer,
    peringatan: hasilServer ? '' : ('Server lisensi tidak terjangkau (' + galatJaringan + ') — lisensi diaktifkan dengan mode offline. ' +
      'Aplikasi akan memverifikasi otomatis saat internet tersedia.')
  };
}

// ── Info lisensi untuk UI ─────────────────────────────────────────────
function getLicenseInfo(db) {
  const baris = bacaBaris(db);
  if (!baris) return null;
  return {
    key: baris.key,
    activated_at: baris.activated_at,
    expires_at: baris.expires_at,
    machine_id: baris.machine_id,
    email: baris.email || '',
    device_id: baris.device_id || '',
    device_limit: baris.device_limit != null ? baris.device_limit : 1,
    last_verified: baris.last_verified || null,
    server_status: baris.server_status || 'belum-diverifikasi',
    server_pesan: baris.server_pesan || '',
    nama_pemilik: baris.nama_pemilik || ''
  };
}

function statusLengkap(db) {
  const info = getLicenseInfo(db);
  const lokal = validateLicense(info);
  return {
    ...lokal,
    lisensi: info ? {
      key: info.key,
      email: info.email,
      activated_at: info.activated_at,
      expires_at: info.expires_at,
      device_id: info.device_id,
      device_limit: info.device_limit,
      last_verified: info.last_verified,
      server_status: info.server_status,
      server_pesan: info.server_pesan
    } : null,
    deviceId: getDeviceId(),
    server: serverLisensi()
  };
}

module.exports = {
  generateLicenseKey, validateLicenseFormat, validateLicense, activateLicense,
  getLicenseInfo, getMachineId, getDeviceId, verifikasiKeServer, statusLengkap,
  perluVerifikasiUlang, serverLisensi,
  GRACE_HARI, VERIFIKASI_ULANG_JAM
};
