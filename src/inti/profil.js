// ═══════════════════════════════════════════════════════════
//  YTmads Studio — PENGELOLA PROFIL CHROME
//
//  Pola terbaik (mengikuti "management-nano"):
//    • 1 akun / 1 channel  =  1 folder profil Chrome
//    • setiap profil punya metadata JSON sendiri
//      (nama, label, catatan, start URL, user-agent, proxy, port)
//    • Chrome dijalankan dengan --user-data-dir=<folder profil>
//      + --remote-debugging-port=<port> sehingga bisa dikendalikan
//      lewat CDP (Chrome DevTools Protocol) untuk deteksi channel.
//
//  Semua folder profil tersimpan di  <folder aplikasi>/profiles/
//  sehingga portabel — pindah folder, data ikut.
// ═══════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn, execFileSync, execFile } = require('child_process');
const ua = require('./useragent');

let akarPortable = process.cwd();
const prosesJalan = new Map();     // slug -> ChildProcess
const PORT_AWAL = 9222;

// ── Lokasi ────────────────────────────────────────────────────────────
function setAkar(a) {
  if (a) akarPortable = path.resolve(a);
}
function akarAplikasi() { return akarPortable; }
function akarProfil() { return path.join(akarPortable, 'profiles'); }
function folderProfil(slug) { return path.join(akarProfil(), String(slug)); }
function berkasMeta(slug) { return path.join(folderProfil(slug), 'profile.json'); }

function pastikanAkar() {
  const d = akarProfil();
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  return d;
}

// ── Cari Chrome/Edge/Brave di komputer ────────────────────────────────
function kandidatChrome() {
  const daftar = [];
  if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const lokal = process.env['LOCALAPPDATA'] || '';
    [
      [pf, 'Google/Chrome/Application/chrome.exe'],
      [pf86, 'Google/Chrome/Application/chrome.exe'],
      [lokal, 'Google/Chrome/Application/chrome.exe'],
      [pf, 'Microsoft/Edge/Application/msedge.exe'],
      [pf86, 'Microsoft/Edge/Application/msedge.exe'],
      [pf, 'BraveSoftware/Brave-Browser/Application/brave.exe'],
      [pf86, 'BraveSoftware/Brave-Browser/Application/brave.exe']
    ].forEach(([base, sisa]) => { if (base) daftar.push(path.join(base, sisa)); });
    // Registry (paling akurat kalau Chrome dipasang di lokasi lain)
    ['HKCU', 'HKLM'].forEach(hive => {
      try {
        const out = execFileSync('reg', ['query',
          `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe`, '/ve'],
          { encoding: 'utf8', timeout: 4000, windowsHide: true });
        const m = out.match(/REG_SZ\s+(.+?)\s*$/m);
        if (m && m[1]) daftar.unshift(m[1].replace(/^"|"$/g, '').trim());
      } catch (_) { /* tidak ada */ }
    });
  } else if (process.platform === 'darwin') {
    daftar.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    daftar.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else {
    daftar.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  return daftar;
}

let chromeCache = null;
function cariChrome() {
  if (chromeCache && fs.existsSync(chromeCache)) return chromeCache;
  for (const c of kandidatChrome()) {
    try { if (c && fs.existsSync(c)) { chromeCache = c; return c; } } catch (_) {}
  }
  return null;
}

// ── Port bebas ────────────────────────────────────────────────────────
function portBebas(mulai = PORT_AWAL) {
  const dipakai = new Set();
  for (const p of prosesJalan.values()) if (p && p.port) dipakai.add(p.port);
  for (const meta of bacaSemuaMeta()) if (meta.debugPort) dipakai.add(Number(meta.debugPort));
  let p = mulai;
  while (dipakai.has(p) && p < mulai + 200) p++;
  return p;
}

// ── Metadata profil ───────────────────────────────────────────────────
function slugify(nama) {
  return String(nama || 'profil').trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'profil';
}

function bacaMeta(slug) {
  const f = berkasMeta(slug);
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; }
}

function tulisMeta(slug, meta) {
  const dir = folderProfil(slug);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(berkasMeta(slug), JSON.stringify(meta, null, 2), 'utf8');
  return meta;
}

function bacaSemuaMeta() {
  const akar = akarProfil();
  if (!fs.existsSync(akar)) return [];
  const hasil = [];
  for (const nama of fs.readdirSync(akar)) {
    const dir = path.join(akar, nama);
    let st;
    try { st = fs.statSync(dir); } catch (_) { continue; }
    if (!st.isDirectory()) continue;
    const meta = bacaMeta(nama);
    if (meta) hasil.push(meta);
  }
  return hasil;
}

// Email Google yang sudah login di profil itu (dibaca dari Preferences Chrome)
function akunGoogle(slug) {
  const kandidat = [
    path.join(folderProfil(slug), 'Default', 'Preferences'),
    path.join(folderProfil(slug), 'Preferences')
  ];
  for (const f of kandidat) {
    if (!fs.existsSync(f)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      const info = j.account_info || [];
      if (info.length) {
        return info.map(a => ({
          email: a.email || '',
          nama: a.full_name || a.given_name || '',
          gaia: a.gaia || ''
        }));
      }
    } catch (_) { /* lewati */ }
  }
  return [];
}

// ── Daftar / buat / ubah / hapus ──────────────────────────────────────
function daftarProfil() {
  pastikanAkar();
  const akar = akarProfil();
  const hasil = [];
  for (const nama of fs.readdirSync(akar)) {
    const dir = path.join(akar, nama);
    let st;
    try { st = fs.statSync(dir); } catch (_) { continue; }
    if (!st.isDirectory()) continue;

    let meta = bacaMeta(nama);
    if (!meta) {
      // folder profil yang ada tanpa metadata → buat metadata dasar
      meta = {
        slug: nama, nama, label: nama, catatan: '',
        startUrl: 'https://www.youtube.com', userAgent: '', proxy: '',
        debugPort: 0, channelId: '', dibuat: new Date().toISOString()
      };
    }
    meta.slug = nama;
    const akun = akunGoogle(nama);
    const cekUA = ua.periksa(meta.userAgent || '');
    hasil.push({
      ...meta,
      akunGoogle: akun,
      jalan: !!prosesJalan.get(nama),
      port: prosesJalan.get(nama) ? prosesJalan.get(nama).port : (meta.debugPort || 0),
      folder: dir,
      ukuranMB: hitungUkuranMB(dir),
      // Ringkasan User Agent supaya UI bisa menampilkan pil "UA: Chrome 131 · Windows"
      userAgentRingkas: cekUA.ringkas || '',
      userAgentDikunci: meta.userAgentDikunci !== false,
      userAgentSumber: meta.userAgentSumber || (meta.userAgent ? 'lama' : '')
    });
  }
  hasil.sort((a, b) => String(a.nama).localeCompare(String(b.nama)));
  return hasil;
}

function hitungUkuranMB(dir) {
  // perkiraan cepat: hanya berkas di 1 level + subfolder utama
  let total = 0;
  const telusuri = (d, dalam) => {
    let isi;
    try { isi = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of isi) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (dalam < 2) telusuri(p, dalam + 1); }
      else { try { total += fs.statSync(p).size; } catch (_) {} }
    }
  };
  telusuri(dir, 0);
  return Math.round(total / 1048576 * 10) / 10;
}

function buatProfil(data = {}) {
  pastikanAkar();
  let slug = slugify(data.slug || data.nama);
  let n = 1;
  while (fs.existsSync(folderProfil(slug))) { slug = slugify(data.nama) + '-' + (++n); }

  // ── User Agent: pilih SEKALI, lalu DIKUNCI ──────────────────────────
  //  Bila user mengisi sendiri → pakai isian user.
  //  Bila dibiarkan kosong → ambil UA stabil (deterministik dari slug),
  //  bukan acak setiap kali, supaya tidak pernah "gonta-ganti".
  const uaIsian = String(data.userAgent || '').trim();
  const uaKode = String(data.userAgentKode || '').trim();
  let uaFinal = uaIsian || (uaKode ? ua.dariKode(uaKode) : '') || ua.uaStabil(slug);
  if (!ua.periksa(uaFinal).valid) uaFinal = ua.uaBawaanOS();
  const sumber = uaIsian ? 'user' : (uaKode ? 'pilihan' : 'otomatis');

  const meta = {
    slug,
    nama: data.nama || slug,
    label: data.label || data.nama || slug,
    catatan: data.catatan || '',
    startUrl: data.startUrl || 'https://www.youtube.com',
    userAgent: uaFinal,
    userAgentSumber: sumber,
    userAgentDikunci: true,
    userAgentDiset: new Date().toISOString(),
    proxy: data.proxy || '',
    debugPort: Number(data.debugPort) || portBebas(),
    channelId: data.channelId || '',
    youtubeChannelId: data.youtubeChannelId || '',
    youtubeChannelName: data.youtubeChannelName || '',
    dibuat: new Date().toISOString()
  };
  tulisMeta(slug, meta);
  return meta;
}

/**
 * Mengubah User Agent sebuah profil secara SENGAJA.
 * Wajib memakai ini (bukan ubahProfil biasa) supaya UA tidak pernah
 * tertimpa tanpa niat. Dicatat di log supaya jejaknya jelas.
 */
function gantiUA(slug, uaBaru) {
  const meta = bacaMeta(slug);
  if (!meta) throw new Error('Profil tidak ditemukan: ' + slug);
  const kode = ua.dariKode(uaBaru);
  const nilai = kode || String(uaBaru || '').trim();
  const cek = ua.periksa(nilai);
  if (!cek.valid) throw new Error(cek.pesan);

  const baru = {
    ...meta,
    userAgent: nilai,
    userAgentSumber: 'user',
    userAgentDikunci: true,
    userAgentDiset: new Date().toISOString(),
    userAgentDiubah: new Date().toISOString()
  };
  tulisMeta(slug, baru);
  return baru;
}

function ubahProfil(slug, data = {}) {
  const meta = bacaMeta(slug);
  if (!meta) throw new Error('Profil tidak ditemukan: ' + slug);

  // ── UA permanen: TIDAK boleh berubah lewat jalur ubah biasa ─────────
  //  Permintaan user: "user agent yang sudah di setup tidak boleh gonta
  //  ganti, harus sama dengan yang disetup". Karena itu perubahan UA
  //  hanya lewat gantiUA() dengan penanda niat `gantiUserAgent: true`.
  let uaFinal = meta.userAgent;
  if (data.userAgent !== undefined && String(data.userAgent).trim() !== String(meta.userAgent || '')) {
    if (!data.gantiUserAgent) {
      const e = new Error(
        'User Agent profil ini sudah dikunci (' + (meta.userAgent || '') + '). ' +
        'Agar tidak gonta-ganti, perubahan UA harus disengaja lewat tombol "Ganti User Agent".');
      e.kode = 'UA_TERKUNCI';
      e.userAgent = meta.userAgent;
      throw e;
    }
    const cek = ua.periksa(String(data.userAgent).trim());
    if (!cek.valid) throw new Error(cek.pesan);
    uaFinal = String(data.userAgent).trim();
  }

  const baru = {
    ...meta,
    nama: data.nama !== undefined ? data.nama : meta.nama,
    label: data.label !== undefined ? data.label : meta.label,
    catatan: data.catatan !== undefined ? data.catatan : meta.catatan,
    startUrl: data.startUrl !== undefined ? data.startUrl : meta.startUrl,
    userAgent: uaFinal,
    userAgentDikunci: true,
    proxy: data.proxy !== undefined ? data.proxy : meta.proxy,
    debugPort: data.debugPort !== undefined ? Number(data.debugPort) : meta.debugPort,
    channelId: data.channelId !== undefined ? data.channelId : meta.channelId,
    youtubeChannelId: data.youtubeChannelId !== undefined ? data.youtubeChannelId : meta.youtubeChannelId,
    youtubeChannelName: data.youtubeChannelName !== undefined ? data.youtubeChannelName : meta.youtubeChannelName
  };
  if (data.userAgent !== undefined && data.gantiUserAgent) {
    baru.userAgentSumber = 'user';
    baru.userAgentDiset = new Date().toISOString();
  }
  tulisMeta(slug, baru);
  return baru;
}

/**
 * Pastikan profil lama (dibuat sebelum fitur UA ada) mendapat UA permanen.
 * Idempoten: profil yang sudah punya UA tidak disentuh.
 */
function pastikanUA(slug) {
  const meta = bacaMeta(slug);
  if (!meta) return null;
  if (meta.userAgent && ua.periksa(meta.userAgent).valid) {
    if (!meta.userAgentDikunci) { meta.userAgentDikunci = true; tulisMeta(slug, meta); }
    return meta;
  }
  const uaFinal = ua.uaStabil(slug);
  const baru = {
    ...meta,
    userAgent: uaFinal,
    userAgentSumber: 'otomatis',
    userAgentDikunci: true,
    userAgentDiset: new Date().toISOString()
  };
  tulisMeta(slug, baru);
  return baru;
}

/** Ringkasan UA satu profil untuk ditampilkan di UI. */
function infoUA(slug) {
  const meta = bacaMeta(slug) || {};
  const nilai = meta.userAgent || '';
  const cek = ua.periksa(nilai);
  return {
    userAgent: nilai,
    ringkas: cek.ringkas || '(belum diatur)',
    sumber: meta.userAgentSumber || (nilai ? 'lama' : ''),
    dikunci: meta.userAgentDikunci !== false,
    diset: meta.userAgentDiset || meta.dibuat || '',
    diubah: meta.userAgentDiubah || ''
  };
}

function hapusProfil(slug) {
  const dir = folderProfil(slug);
  if (!fs.existsSync(dir)) throw new Error('Profil tidak ditemukan: ' + slug);
  tutupChrome(slug);
  fs.rmSync(dir, { recursive: true, force: true });
  prosesJalan.delete(slug);
  return true;
}

// ── Jalankan / hentikan Chrome ────────────────────────────────────────
function argsChrome(meta) {
  const dir = folderProfil(meta.slug);
  const args = [
    `--user-data-dir=${dir}`,
    `--remote-debugging-port=${meta.debugPort}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,ChromeWhatsNewUI,PrivacySandboxSettings4',
    '--disable-popup-blocking',
    '--disable-session-crashed-bubble',
    '--disable-infobars',
    '--start-maximized'
  ];
  if (meta.userAgent) args.push(`--user-agent=${meta.userAgent}`);
  if (meta.proxy) args.push(`--proxy-server=${meta.proxy}`);
  args.push(meta.startUrl || 'https://www.youtube.com');
  return args;
}

// ── Buka URL di dalam profil tertentu ─────────────────────────────────
/**
 * Membuka sebuah URL DI DALAM profil Chrome milik channel.
 *
 * Dipakai alur OAuth: supaya login Google memakai akun yang sudah ada di
 * profil channel (bukan profil lain), halaman izin Google dibuka di
 * profil itu sendiri. Jadi user tidak perlu login dua kali —
 * sekali login Google di profil, channel + akun + profil jadi satu.
 *
 * Bila Chrome profil itu sudah jalan, cukup buka tab baru lewat CDP
 * supaya tidak menabrak sesi yang sedang berjalan.
 */
async function bukaUrlDiProfil(slug, url) {
  const meta = pastikanUA(slug);
  if (!meta) throw new Error('Profil tidak ditemukan: ' + slug);

  const sedangJalan = prosesJalan.get(slug);
  if (sedangJalan && sedangJalan.port) {
    try {
      // Chrome modern: /json/new wajib PUT
      const tab = await httpJson(
        `http://127.0.0.1:${sedangJalan.port}/json/new?${encodeURIComponent(url)}`, 'PUT');
      if (tab && tab.id) return { cara: 'tab-baru', slug, port: sedangJalan.port, tab: tab.id };
    } catch (_) { /* jatuh ke cara buka penuh di bawah */ }
  }

  // Jalankan Chrome dengan profil ini langsung menuju URL tersebut
  const exe = cariChrome();
  if (!exe) throw new Error('Chrome/Edge/Brave tidak ditemukan di komputer ini');
  if (!meta.debugPort) meta.debugPort = portBebas();
  const m2 = { ...meta, startUrl: url };
  tulisMeta(slug, m2);

  const anak = spawn(exe, argsChrome(m2), { detached: false, stdio: 'ignore', windowsHide: false });
  anak.port = m2.debugPort;
  anak.exepath = exe;
  anak.on('exit', () => { if (prosesJalan.get(slug) === anak) prosesJalan.delete(slug); });
  anak.on('error', () => { if (prosesJalan.get(slug) === anak) prosesJalan.delete(slug); });
  prosesJalan.set(slug, anak);
  return { cara: 'chrome-baru', slug, pid: anak.pid, port: m2.debugPort };
}

function bukaChrome(slug) {
  let meta = bacaMeta(slug);
  if (!meta) throw new Error('Profil tidak ditemukan: ' + slug);
  const exe = cariChrome();
  if (!exe) throw new Error('Chrome/Edge/Brave tidak ditemukan di komputer ini');

  // Pastikan profil selalu punya UA permanen sebelum dibuka — jadi
  // UA tidak pernah berubah walau profil dibuat sebelum fitur ini ada.
  meta = pastikanUA(slug) || meta;

  if (!meta.debugPort) meta.debugPort = portBebas();
  tulisMeta(slug, meta);

  const args = argsChrome(meta);
  const anak = spawn(exe, args, { detached: false, stdio: 'ignore', windowsHide: false });
  anak.port = meta.debugPort;
  anak.exepath = exe;
  anak.on('exit', () => { if (prosesJalan.get(slug) === anak) prosesJalan.delete(slug); });
  anak.on('error', () => { if (prosesJalan.get(slug) === anak) prosesJalan.delete(slug); });
  prosesJalan.set(slug, anak);
  return { slug, pid: anak.pid, port: meta.debugPort, exe, args };
}

function tutupChrome(slug) {
  const anak = prosesJalan.get(slug);
  if (!anak) return { ditutup: false, alasan: 'tidak berjalan dari aplikasi ini' };
  try {
    if (process.platform === 'win32' && anak.pid) {
      spawn('taskkill', ['/PID', String(anak.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      anak.kill('SIGTERM');
      setTimeout(() => { try { anak.kill('SIGKILL'); } catch (_) {} }, 2500);
    }
  } catch (_) { /* sudah mati */ }
  prosesJalan.delete(slug);
  return { ditutup: true };
}

// ── HTTP kecil untuk CDP ──────────────────────────────────────────────
function httpJson(url, metode = 'GET', timeout = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: metode, timeout }, (res) => {
      let buf = '';
      res.on('data', d => buf += d);
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error('Bukan JSON: ' + buf.slice(0, 120))); }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    req.end();
  });
}

async function statusProfil(slug) {
  const meta = bacaMeta(slug);
  if (!meta) throw new Error('Profil tidak ditemukan: ' + slug);
  const port = (prosesJalan.get(slug) && prosesJalan.get(slug).port) || meta.debugPort;
  if (!port) return { jalan: false, port: 0 };
  try {
    const v = await httpJson(`http://127.0.0.1:${port}/json/version`, 'GET', 2500);
    return { jalan: true, port, browser: v.Browser || '', userAgent: v['User-Agent'] || '' };
  } catch (_) {
    return { jalan: false, port };
  }
}

// ── CDP: evaluasi JavaScript di sebuah tab ────────────────────────────
function evaluasiCDP(wsUrl, ekspresi, timeout = 15000) {
  return new Promise((resolve, reject) => {
    let WebSocket;
    try { WebSocket = require('ws'); } catch (_) { return reject(new Error('paket ws tidak tersedia')); }
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false });
    const id = 1;
    const timer = setTimeout(() => { try { ws.close(); } catch (_) {} reject(new Error('CDP timeout')); }, timeout);
    ws.on('open', () => {
      ws.send(JSON.stringify({
        id, method: 'Runtime.evaluate',
        params: { expression: ekspresi, returnByValue: true, awaitPromise: true }
      }));
    });
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
      if (msg.id !== id) return;
      clearTimeout(timer);
      try { ws.close(); } catch (_) {}
      if (msg.error) return reject(new Error(msg.error.message || 'CDP error'));
      const r = msg.result && msg.result.result;
      resolve(r && 'value' in r ? r.value : null);
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

// Cari tab yang cocok, atau buka tab baru
async function siapkanTab(port, url, cocok) {
  const daftar = await httpJson(`http://127.0.0.1:${port}/json/list`);
  const pages = (daftar || []).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
  let tab = pages.find(t => cocok(t));
  if (tab) return tab;
  // buka tab baru (Chrome modern butuh PUT)
  try {
    const baru = await httpJson(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, 'PUT');
    if (baru && baru.webSocketDebuggerUrl) return baru;
  } catch (_) { /* lanjut ke cara lama */ }
  const lagi = await httpJson(`http://127.0.0.1:${port}/json/list`);
  return (lagi || []).filter(t => t.type === 'page' && t.webSocketDebuggerUrl)[0] || null;
}

const SKRIP_DETEKSI = `(() => {
  const teks = (sel) => { const e = document.querySelector(sel); return e ? (e.textContent || '').trim() : ''; };
  const out = { url: location.href, judul: document.title, login: false, email: '', namaChannel: '', handle: '', channelId: '', subscriber: '' };

  // 1) Nama & handle channel dari beberapa kemungkinan penanda YouTube
  out.namaChannel = teks('ytd-channel-name #text') || teks('#channel-name #text') ||
                    teks('ytd-account-item-renderer #name') || teks('#account-name') || '';
  out.handle = teks('#channel-handle') || teks('ytd-channel-handle #text') || teks('#handle') || '';
  out.email  = teks('#email') || teks('ytd-account-item-renderer #email') || '';

  // 2) Cadangan: baca ytInitialData yang ditanam YouTube
  try {
    const html = document.documentElement.innerHTML;
    if (!out.namaChannel) {
      let m = html.match(/"channelMetadataRenderer":\\{[^}]*?"title":"(.*?)"/);
      if (m) out.namaChannel = m[1];
    }
    if (!out.channelId) {
      let m = html.match(/"channelMetadataRenderer":\\{[^}]*?"externalId":"(.*?)"/) ||
              html.match(/"externalChannelId":"(.*?)"/) ||
              html.match(/"channelId":"(UC[\\w-]{20,})"/);
      if (m) out.channelId = m[1];
    }
    if (!out.subscriber) {
      let m = html.match(/"subscriberCountText":\\{"simpleText":"(.*?)"/);
      if (m) out.subscriber = m[1];
    }
  } catch (e) {}

  // 3) Penanda sudah login
  out.login = !!(out.namaChannel || out.email ||
    document.querySelector('ytd-topbar-menu-button-renderer #avatar-btn, #avatar-btn, button[aria-label*="Account"]'));

  // 4) Cadangan terakhir: judul halaman
  if (!out.namaChannel && out.judul) {
    const m = out.judul.match(/^(.+?)\\s*[-–]\\s*YouTube/);
    if (m) out.namaChannel = m[1].trim();
  }
  return out;
})()`;

// Deteksi channel yang login di profil ini (lewat CDP ke Chrome yang jalan)
async function deteksiChannel(slug) {
  const meta = bacaMeta(slug);
  if (!meta) throw new Error('Profil tidak ditemukan: ' + slug);

  let port = (prosesJalan.get(slug) && prosesJalan.get(slug).port) || meta.debugPort;
  let st = port ? await statusProfil(slug) : { jalan: false };

  // Kalau Chrome belum jalan, jalankan dulu (langsung ke halaman akun)
  if (!st.jalan) {
    const m2 = bacaMeta(slug);
    m2.startUrl = 'https://www.youtube.com/account';
    tulisMeta(slug, m2);
    const r = bukaChrome(slug);
    port = r.port;
    // beri waktu Chrome & halaman siap
    for (let i = 0; i < 20; i++) {
      await new Promise(r2 => setTimeout(r2, 1000));
      const s = await statusProfil(slug);
      if (s.jalan) break;
    }
  }

  const tab = await siapkanTab(port, 'https://www.youtube.com/account',
    t => /youtube\.com/.test(t.url || ''));
  if (!tab) throw new Error('Tidak bisa membuka tab YouTube di profil ini');

  // Beri waktu halaman memuat
  await new Promise(r => setTimeout(r, 2500));
  let hasil = null;
  for (let i = 0; i < 3; i++) {
    try {
      hasil = await evaluasiCDP(tab.webSocketDebuggerUrl, SKRIP_DETEKSI, 15000);
      if (hasil && (hasil.namaChannel || hasil.email)) break;
    } catch (_) { /* ulangi */ }
    await new Promise(r => setTimeout(r, 2000));
  }

  const akun = akunGoogle(slug);
  if (hasil) {
    if (!hasil.email && akun.length) hasil.email = akun[0].email;
    hasil.akunGoogle = akun;
  }

  // Simpan hasil ke metadata supaya tampil di daftar
  if (hasil && (hasil.namaChannel || hasil.channelId || hasil.email)) {
    const baru = {
      ...bacaMeta(slug),
      youtubeChannelId: hasil.channelId || meta.youtubeChannelId || '',
      youtubeChannelName: hasil.namaChannel || meta.youtubeChannelName || '',
      googleEmail: hasil.email || meta.googleEmail || '',
      deteksiTerakhir: new Date().toISOString()
    };
    tulisMeta(slug, baru);
  }
  return hasil;
}

// Info ringkas untuk halaman Channel
function ringkasan() {
  const daftar = daftarProfil();
  return {
    total: daftar.length,
    jalan: daftar.filter(p => p.jalan).length,
    chrome: cariChrome(),
    akar: akarProfil(),
    profil: daftar
  };
}

module.exports = {
  setAkar, akarAplikasi, akarProfil, folderProfil,
  cariChrome, kandidatChrome, portBebas, slugify,
  bacaMeta, tulisMeta, daftarProfil, buatProfil, ubahProfil, hapusProfil,
  akunGoogle, bukaChrome, tutupChrome, statusProfil,
  deteksiChannel, ringkasan,
  // User Agent per profil (permanen — tidak gonta-ganti)
  gantiUA, pastikanUA, infoUA, argsChrome,
  // Buka URL di dalam profil (dipakai OAuth: login pakai akun profil)
  bukaUrlDiProfil
};
