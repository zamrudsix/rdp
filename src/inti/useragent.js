// ═══════════════════════════════════════════════════════════
//  YTmads Studio — USER AGENT PER PROFIL (permanen)
//
//  Permintaan user: User Agent bisa di-setup SENDIRI (seperti
//  management-nano), dan setelah di-set TIDAK BOLEH gonta-ganti —
//  profil/channel itu harus selalu memakai UA yang sama persis.
//
//  Cara kerja:
//    • Saat profil dibuat, UA diambil dari: isian user → kalau kosong,
//      dipilih SEKALI dari daftar UA Chrome asli (deterministik dari
//      slug profil, jadi hasilnya selalu sama walau app dibuka ulang).
//    • UA disimpan di profile.json + tabel chrome_profiles, lalu
//      DIKUNCI (userAgentDikunci = true).
//    • Setiap kali Chrome dijalankan, UA itu dipakai lewat
//      `--user-agent=...`. Tidak pernah diacak ulang.
//
//  Catatan penting: UA hanya mengubah lapisan HTTP. Agar profil tetap
//  konsisten (tidak "UA Chrome 122 di Windows tapi font/GPU Linux"),
//  UA bawaan dipilih dari keluarga OS yang sama dengan komputer user.
// ═══════════════════════════════════════════════════════════
'use strict';

// Daftar UA Chrome/Edge asli — dipakai untuk pilihan cepat di UI.
const DAFTAR = [
  { kode: 'win-chrome', label: 'Chrome 131 · Windows 10/11', ua:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
  { kode: 'win-chrome-129', label: 'Chrome 129 · Windows 10/11', ua:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36' },
  { kode: 'win-edge', label: 'Edge 131 · Windows 10/11', ua:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0' },
  { kode: 'mac-chrome', label: 'Chrome 131 · macOS (Intel)', ua:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
  { kode: 'mac-arm', label: 'Chrome 131 · macOS (Apple Silicon)', ua:
    'Mozilla/5.0 (Macintosh; ARM Mac OS X 14_2_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
  { kode: 'linux-chrome', label: 'Chrome 131 · Linux x86_64', ua:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
  { kode: 'win-chrome-124', label: 'Chrome 124 · Windows 10/11', ua:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36' },
  { kode: 'win-firefox', label: 'Firefox 133 · Windows 10/11', ua:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0' },
  { kode: 'android-chrome', label: 'Chrome 131 · Android 14 (HP)', ua:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' },
  { kode: 'iphone-safari', label: 'Safari · iPhone iOS 17', ua:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' }
];

/** Daftar UA untuk dropdown UI. */
function daftar() {
  return DAFTAR.map(d => ({ kode: d.kode, label: d.label, ua: d.ua }));
}

/** UA default yang paling cocok dengan OS komputer ini. */
function uaBawaanOS() {
  const p = process.platform;
  if (p === 'win32') return DAFTAR.find(d => d.kode === 'win-chrome').ua;
  if (p === 'darwin') return DAFTAR.find(d => d.kode === 'mac-chrome').ua;
  return DAFTAR.find(d => d.kode === 'linux-chrome').ua;
}

/**
 * UA otomatis yang STABIL untuk sebuah profil.
 * Deterministik dari slug: profil yang sama selalu mendapat UA yang sama,
 * jadi tidak mungkin "gonta-ganti" walau app ditutup-buka.
 * @param {string} slug nama profil (jadi benih pilihan)
 */
function uaStabil(slug) {
  const kandidat = DAFTAR.filter(d => {
    // Jangan beri UA HP/tablet untuk profil desktop
    if (process.platform === 'win32') return d.kode.startsWith('win-');
    if (process.platform === 'darwin') return d.kode.startsWith('mac-');
    return d.kode.startsWith('linux-') || d.kode === 'win-chrome';
  });
  const pakai = kandidat.length ? kandidat : DAFTAR;
  let h = 0;
  const s = String(slug || 'profil');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return pakai[h % pakai.length].ua;
}

/** Cari UA lengkap dari kode pilihan UI (mis. 'win-chrome'). */
function dariKode(kode) {
  const d = DAFTAR.find(x => x.kode === kode);
  return d ? d.ua : '';
}

/**
 * Periksa kewajaran UA buatan user.
 * @returns {{valid: boolean, pesan: string, ringkas: string}}
 */
function periksa(ua) {
  const s = String(ua || '').trim();
  if (!s) return { valid: false, pesan: 'User Agent kosong', ringkas: '' };
  if (s.length < 25) return { valid: false, pesan: 'User Agent terlalu pendek (minimal 25 karakter)', ringkas: '' };
  if (s.length > 512) return { valid: false, pesan: 'User Agent terlalu panjang (maksimal 512 karakter)', ringkas: '' };
  if (/[\r\n]/.test(s)) return { valid: false, pesan: 'User Agent tidak boleh berisi baris baru', ringkas: '' };

  // Rangkum: sistem operasi + peramban
  let os = 'Tidak diketahui', peramban = 'Tidak diketahui';
  if (/Windows NT 10/.test(s)) os = 'Windows 10/11';
  else if (/Windows NT/.test(s)) os = 'Windows';
  else if (/Macintosh|Mac OS X/.test(s)) os = 'macOS';
  else if (/Android/.test(s)) os = 'Android';
  else if (/iPhone|iPad/.test(s)) os = 'iOS';
  else if (/Linux/.test(s)) os = 'Linux';

  const mChrome = s.match(/Chrome\/(\d+)/);
  const mFirefox = s.match(/Firefox\/(\d+)/);
  const mSafari = s.match(/Version\/(\d+)[\d.]*\s*(Mobile\/\w+\s*)?Safari/);
  const mEdge = /Edg\//.test(s);
  if (mEdge && mChrome) peramban = 'Edge ' + mChrome[1];
  else if (mChrome) peramban = 'Chrome ' + mChrome[1];
  else if (mFirefox) peramban = 'Firefox ' + mFirefox[1];
  else if (mSafari) peramban = 'Safari ' + mSafari[1];

  return { valid: true, pesan: '', ringkas: `${peramban} · ${os}`, os, peramban };
}

/** Apakah UA terlihat seperti peramban sungguhan (bukan string acak). */
function sepertiPeramban(ua) {
  return /Mozilla\/5\.0/.test(String(ua || ''));
}

module.exports = { daftar, uaBawaanOS, uaStabil, dariKode, periksa, sepertiPeramban, DAFTAR };
