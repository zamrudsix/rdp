// ═══════════════════════════════════════════════════════════════
//  Panel — keamanan akses versi WEB
//
//  Versi desktop dilindungi gerbang lisensi + hanya jalan di komputer
//  pemiliknya. Versi web terbuka lewat jaringan (PC / HP), jadi butuh
//  satu lapis lagi: kata sandi panel.
//
//  Isi:
//    • baca/tulis config.json  (port, host, sandi, tema bawaan)
//    • set / cek kata sandi    (scrypt, tanpa pernah menyimpan teks asli)
//    • token sesi bertanda tangan HMAC (tanpa penyimpanan sisi server)
//    • middleware gerbang      (menutup seluruh /api bila belum masuk)
//
//  Berkas ini TIDAK menyimpan kata sandi dalam bentuk teks. Yang
//  tersimpan hanya sidik scrypt + garamnya.
// ═══════════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const AKAR = path.join(__dirname, '..', '..');
const BERKAS_KONFIG = path.join(AKAR, 'config.json');

const LAMA_SESI_MS = 30 * 24 * 60 * 60 * 1000;   // 30 hari
const DEFAULT_USERNAME = 'ponco';
const DEFAULT_PASSWORD = 'ponco999';

const BAWAAN = {
  port: 7620,
  host: '0.0.0.0',
  tema: 'gelap',
  // Akun panel
  username: DEFAULT_USERNAME,
  // Bidang keamanan (diisi saat sandi dibuat)
  sandiSidik: null,
  sandiGaram: null,
  rahasiaSesi: null,
  // Nomor generasi sesi. Dinaikkan setiap kali pengguna keluar (logout),
  // sehingga SEMUA token yang sudah diterbitkan langsung tidak berlaku.
  sesiGenerasi: 0,
  // Folder unggahan berkas dari HP / PC
  folderUnggahan: 'unggahan'
};

let _konfig = null;
let _capWaktuKonfig = 0;   // mtime+ukuran berkas saat terakhir dibaca

function capWaktuBerkas() {
  try {
    const s = fs.statSync(BERKAS_KONFIG);
    return s.mtimeMs * 1000 + s.size;
  } catch (_) { return 0; }
}

function bacaKonfig() {
  // Konfigurasi bisa diubah dari LUAR proses server (alat/sandi.js, atau
  // penyuntingan config.json langsung). Jadi cache di memori harus
  // diperiksa ulang terhadap berkasnya — kalau tidak, sandi yang baru
  // diatur lewat terminal tidak akan dikenali server yang sedang jalan.
  const cap = capWaktuBerkas();
  if (_konfig && cap === _capWaktuKonfig) return _konfig;

  let isi = {};
  try {
    if (fs.existsSync(BERKAS_KONFIG)) {
      isi = JSON.parse(fs.readFileSync(BERKAS_KONFIG, 'utf8'));
    }
  } catch (e) {
    console.error('[panel] config.json rusak, memakai bawaan:', e.message);
    isi = {};
  }
  _konfig = Object.assign({}, BAWAAN, isi);
  // Instal kredensial bawaan sekali pada instalasi baru. Kata sandi tidak
  // disimpan dalam bentuk teks, hanya hash scrypt + salt.
  if (!_konfig.sandiSidik || !_konfig.sandiGaram) {
    const garam = crypto.randomBytes(16).toString('hex');
    _konfig.username = DEFAULT_USERNAME;
    _konfig.sandiGaram = garam;
    _konfig.sandiSidik = sidikSandi(DEFAULT_PASSWORD, garam);
    try { fs.writeFileSync(BERKAS_KONFIG, JSON.stringify(_konfig, null, 2) + '\n', { mode: 0o600 }); } catch (_) {}
    _capWaktuKonfig = capWaktuBerkas();
  }
  _capWaktuKonfig = capWaktuBerkas();

  // Rahasia sesi dibuat sekali & disimpan, supaya sesi tidak batal
  // setiap kali server dijalankan ulang.
  if (!_konfig.rahasiaSesi) {
    _konfig.rahasiaSesi = crypto.randomBytes(32).toString('hex');
    tulisKonfig();
  }
  return _konfig;
}

function tulisKonfig(tambahan) {
  // PENTING: jangan bertumpu pada cache memori saja. Kalau fungsi ini dipanggil
  // dari PROSES BARU (mis. alat/pasang-vps.sh, alat/sandi.js lewat node -e)
  // sebelum bacaKonfig(), maka _konfig masih null → seluruh isi config.json
  // yang sudah ada akan HILANG (sandi panel, port, pengaturan lain).
  // Karena itu berkasnya dibaca dulu, baru digabung.
  let isiLama = null;
  try {
    if (fs.existsSync(BERKAS_KONFIG)) {
      isiLama = JSON.parse(fs.readFileSync(BERKAS_KONFIG, 'utf8'));
    }
  } catch (e) {
    console.error('[panel] config.json rusak saat menulis, memakai nilai yang ada di memori:', e.message);
    isiLama = null;
  }
  const k = Object.assign({}, BAWAAN, isiLama || _konfig || {}, tambahan || {});
  _konfig = k;
  const isi = JSON.stringify(k, null, 2) + '\n';
  fs.writeFileSync(BERKAS_KONFIG, isi, { mode: 0o600 });
  try { fs.chmodSync(BERKAS_KONFIG, 0o600); } catch (_) {}
  _capWaktuKonfig = capWaktuBerkas();   // cache dianggap segar
  return k;
}

// ── Kata sandi ─────────────────────────────────────────────────
function adaSandi() {
  const k = bacaKonfig();
  return !!(k.sandiSidik && k.sandiGaram);
}

function sidikSandi(sandi, garam) {
  // scrypt: lambat dengan sengaja → tahan percobaan tebak berulang
  return crypto.scryptSync(String(sandi), garam, 64).toString('hex');
}

function setSandi(sandiBaru) {
  const garam = crypto.randomBytes(16).toString('hex');
  tulisKonfig({
    sandiGaram: garam,
    sandiSidik: sidikSandi(sandiBaru, garam),
    // Ganti rahasia sesi → semua sesi lama otomatis batal
    rahasiaSesi: crypto.randomBytes(32).toString('hex')
  });
}

function cekSandi(sandi) {
  const k = bacaKonfig();
  if (!k.sandiSidik || !k.sandiGaram) return false;
  const uji = Buffer.from(sidikSandi(sandi, k.sandiGaram), 'hex');
  const asli = Buffer.from(k.sandiSidik, 'hex');
  if (uji.length !== asli.length) return false;
  return crypto.timingSafeEqual(uji, asli);   // banding waktu-tetap
}

function cekAkun(username, sandi) {
  const k = bacaKonfig();
  const nama = String(username || '').trim();
  if (nama !== String(k.username || DEFAULT_USERNAME)) return false;
  return cekSandi(sandi);
}

// ── Token sesi (bertanda tangan, tanpa penyimpanan sisi server) ─
//  Bentuk token: <kedaluwarsa>.<generasi>.<tanda tangan HMAC>
//  Generasi ikut ditandatangani, jadi menaikkannya langsung mencabut
//  seluruh token yang beredar — tanpa perlu menyimpan daftar sesi.
function buatToken() {
  const k = bacaKonfig();
  const sampai = Date.now() + LAMA_SESI_MS;
  const isi = String(sampai) + '.' + String(k.sesiGenerasi || 0);
  const tanda = crypto.createHmac('sha256', k.rahasiaSesi).update(isi).digest('hex');
  return isi + '.' + tanda;
}

function tokenSah(token) {
  if (!token || typeof token !== 'string') return false;
  const pisah = token.split('.');
  if (pisah.length !== 3) return false;
  const [isi, generasi, tanda] = pisah;
  const sampai = Number(isi);
  if (!isFinite(sampai) || sampai < Date.now()) return false;
  const k = bacaKonfig();
  // Sesi sudah dicabut (pengguna keluar) → token lama tidak berlaku lagi.
  if (Number(generasi) !== Number(k.sesiGenerasi || 0)) return false;
  const benar = crypto.createHmac('sha256', k.rahasiaSesi).update(isi + '.' + generasi).digest('hex');
  const a = Buffer.from(tanda, 'hex');
  const b = Buffer.from(benar, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

// Mencabut SEMUA sesi yang sudah diterbitkan (dipakai saat keluar).
// Tanpa ini, cookie yang sudah disalin orang lain tetap bisa dipakai
// sampai kedaluwarsa walaupun pemiliknya sudah menekan "keluar".
function putusSesi() {
  const k = bacaKonfig();
  return tulisKonfig({ sesiGenerasi: Number(k.sesiGenerasi || 0) + 1 });
}

// ── Cookie ─────────────────────────────────────────────────────
const NAMA_COOKIE = 'ytmads_panel';

function ambilToken(req) {
  const raw = req.headers.cookie || '';
  for (const bagian of raw.split(';')) {
    const [n, ...sisa] = bagian.trim().split('=');
    if (n === NAMA_COOKIE) return decodeURIComponent(sisa.join('='));
  }
  return null;
}

// Deteksi HTTPS — langsung (req.secure) atau lewat reverse proxy / tunnel
// (header X-Forwarded-Proto). Dipakai supaya cookie sesi ditandai `Secure`
// HANYA saat benar-benar lewat HTTPS, agar login lewat http://localhost
// (uji lokal) tetap bisa dipakai.
function httpsSaja(req) {
  if (!req) return false;
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function pasangCookie(res, token, req) {
  const umur = Math.floor(LAMA_SESI_MS / 1000);
  // HttpOnly  → tidak bisa dibaca JavaScript (tahan XSS pencurian sesi)
  // SameSite=Lax → tahan CSRF dari situs lain
  // Secure    → hanya dikirim lewat HTTPS (dipasang otomatis bila akses HTTPS)
  const secure = httpsSaja(req) ? '; Secure' : '';
  res.setHeader('Set-Cookie',
    `${NAMA_COOKIE}=${encodeURIComponent(token)}; Max-Age=${umur}; Path=/; HttpOnly; SameSite=Lax${secure}`);
}

function hapusCookie(res, req) {
  const secure = httpsSaja(req) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${NAMA_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`);
}

// ── Middleware gerbang ─────────────────────────────────────────
//  Rute yang tetap boleh diakses tanpa masuk (untuk halaman login).
const TERBUKA = new Set([
  '/api/web/sesi',
  '/api/web/masuk',
  '/api/web/keluar'
]);

function gerbang(req, res, next) {
  if (!adaSandi()) return next();                     // panel belum dikunci
  if (!req.path.startsWith('/api/')) return next();   // berkas statis bebas
  if (TERBUKA.has(req.path)) return next();
  if (tokenSah(ambilToken(req))) return next();
  res.status(401).json({ ok: false, perluMasuk: true, error: 'Panel terkunci — silakan masuk.' });
}

module.exports = {
  AKAR, BERKAS_KONFIG, NAMA_COOKIE, LAMA_SESI_MS,
  bacaKonfig, tulisKonfig,
  adaSandi, setSandi, cekSandi, cekAkun,
  buatToken, tokenSah, ambilToken, pasangCookie, hapusCookie, putusSesi,
  gerbang
};
