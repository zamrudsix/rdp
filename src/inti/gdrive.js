// ═══════════════════════════════════════════════════════════
//  YTmads Studio — SUMBER ASET LIVE
//  Mendukung:
//    • berkas di PC        (path lokal, langsung dipakai FFmpeg)
//    • tautan Google Drive (diunduh ke cache lalu dipakai)
//    • tautan langsung     (http/https .mp4/.mkv — diunduh juga
//                           supaya pemutaran 24/7 stabil)
//
//  Hasil unduhan disimpan di  <folder aplikasi>/cache/
//  sehingga tautan yang sama tidak diunduh dua kali.
// ═══════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { URL } = require('url');

let akarPortable = process.cwd();
function setAkar(a) { if (a) akarPortable = path.resolve(a); }
function akarCache() {
  const d = path.join(akarPortable, 'cache');
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  return d;
}

// ── Kenali jenis sumber ───────────────────────────────────────────────
function idGDrive(tautan) {
  const s = String(tautan || '').trim();
  if (!s) return null;
  let m;
  m = s.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/); if (m) return m[1];
  m = s.match(/[?&]id=([A-Za-z0-9_-]{10,})/); if (m) return m[1];
  m = s.match(/\/d\/([A-Za-z0-9_-]{10,})/); if (m) return m[1];
  m = s.match(/^([A-Za-z0-9_-]{25,})$/) ; if (m) return m[1];   // cuma ID-nya
  return null;
}

function jenisSumber(sumber) {
  const s = String(sumber || '').trim();
  if (!s) return { jenis: 'kosong' };
  if (/^https?:\/\//i.test(s)) {
    if (/drive\.google\.com|docs\.google\.com|drive\.usercontent\.google\.com/i.test(s) || idGDrive(s)) {
      const id = idGDrive(s);
      return { jenis: 'gdrive', id, tautan: s };
    }
    return { jenis: 'url', tautan: s };
  }
  return { jenis: 'lokal', path: s };
}

function namaAman(teks) {
  return String(teks || 'aset').replace(/[^\w.\-]+/g, '_').slice(0, 80);
}

// ── Permintaan HTTP dengan pengikut pengalihan + cookie ───────────────
function minta(url, { headers = {}, metode = 'GET', timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('URL tidak valid: ' + url)); }
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search, method: metode,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) YTmadsStudio/1.0', ...headers },
      timeout
    }, resolve);
    req.on('timeout', () => req.destroy(new Error('koneksi timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function ikuti(url, opsi = {}, maks = 8) {
  let sekarang = url, cookie = opsi.cookie || '';
  for (let i = 0; i < maks; i++) {
    const res = await minta(sekarang, { ...opsi, headers: { ...(opsi.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } });
    if (res.headers['set-cookie']) {
      const baru = res.headers['set-cookie'].map(c => String(c).split(';')[0]).join('; ');
      cookie = cookie ? cookie + '; ' + baru : baru;
    }
    const kode = res.statusCode;
    if (kode >= 300 && kode < 400 && res.headers.location) {
      res.resume();
      sekarang = new URL(res.headers.location, sekarang).toString();
      continue;
    }
    res.cookie = cookie;
    res.urlAkhir = sekarang;
    return res;
  }
  throw new Error('terlalu banyak pengalihan');
}

function bacaSemua(res, maksByte = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    res.on('data', d => { buf = Buffer.concat([buf, d]); if (buf.length > maksByte) { res.destroy(); } });
    res.on('end', () => resolve(buf));
    res.on('error', (e) => resolve(buf.length ? buf : Buffer.alloc(0)));
    res.on('close', () => resolve(buf));
  });
}

// ── Unduh dari Google Drive (termasuk berkas besar >100 MB) ───────────
function ambilTokenKonfirmasi(html, id) {
  // Form konfirmasi virus-scan Google berisi confirm + uuid
  const confirm = (html.match(/name="confirm"\s+value="([^"]+)"/) || [])[1];
  const uuid = (html.match(/name="uuid"\s+value="([^"]+)"/) || [])[1];
  return { confirm: confirm || 't', uuid: uuid || '' };
}

async function unduhGDrive(id, tujuan, onProgres) {
  const base = `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
  let res = await ikuti(base);
  const tipe = String(res.headers['content-type'] || '');
  const panjang = Number(res.headers['content-length'] || 0);

  // Kalau yang kembali HTML → kemungkinan butuh token konfirmasi
  if (tipe.includes('text/html') || (panjang && panjang < 100000 && tipe.includes('html'))) {
    const html = (await bacaSemua(res)).toString('utf8');
    const { confirm, uuid } = ambilTokenKonfirmasi(html, id);
    if (/Google Drive - Quota exceeded|too many users have viewed/i.test(html)) {
      throw new Error('Kuota Google Drive untuk berkas ini sedang penuh — coba lagi nanti atau pakai berkas lokal');
    }
    if (/Sign in|accounts\.google\.com/i.test(html) && /request access|You need access/i.test(html)) {
      throw new Error('Berkas Google Drive tidak bisa diakses publik — ubah izin menjadi "Anyone with the link"');
    }
    const url2 = `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=${confirm}` +
      (uuid ? `&uuid=${uuid}` : '');
    res = await ikuti(url2, { cookie: res.cookie });
  }

  const kode = res.statusCode;
  if (kode >= 400) { res.resume(); throw new Error('Google Drive menolak unduhan (HTTP ' + kode + ')'); }

  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(tujuan);
    let sudah = 0;
    const total = Number(res.headers['content-length'] || 0);
    res.on('data', d => {
      sudah += d.length;
      if (onProgres && total) onProgres(Math.round(sudah / total * 100), sudah, total);
    });
    res.pipe(out);
    out.on('finish', resolve);
    out.on('error', reject);
    res.on('error', reject);
  });
  return { path: tujuan, ukuran: fs.statSync(tujuan).size };
}

async function unduhUrl(tautan, tujuan, onProgres) {
  const res = await ikuti(tautan);
  if (res.statusCode >= 400) { res.resume(); throw new Error('HTTP ' + res.statusCode + ' saat mengunduh'); }
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(tujuan);
    let sudah = 0;
    const total = Number(res.headers['content-length'] || 0);
    res.on('data', d => { sudah += d.length; if (onProgres && total) onProgres(Math.round(sudah / total * 100), sudah, total); });
    res.pipe(out);
    out.on('finish', resolve);
    out.on('error', reject);
    res.on('error', reject);
  });
  return { path: tujuan, ukuran: fs.statSync(tujuan).size };
}

// ── Siapkan sumber jadi berkas lokal yang bisa dibaca FFmpeg ──────────
async function ambilBerikutnyaDariBanyak(sumberMulti, jenis = 'video') {
  const baris = String(sumberMulti || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (!baris.length) throw new Error('Tidak ada tautan Google Drive');

  let semua = [];
  for (const tautan of baris) {
    try {
      const idFolder = idFolderGDrive(tautan);
      if (idFolder) {
        const daftar = await daftarFolderGDrive(idFolder, { hanyaGambar: jenis === 'gambar', maks: 500 });
        const filterFn = jenis === 'gambar'
          ? (f) => /\.(jpe?g|png|webp|gif|bmp|tiff?)$/i.test(f.nama || '')
          : (f) => /\.(mp4|mkv|webm|mov|avi|m4v|flv|wmv)$/i.test(f.nama || '');
        const cocok = daftar.filter(filterFn);
        semua.push(...cocok.map(f => ({ ...f, sumber: tautan })));
      } else {
        const id = idGDrive(tautan);
        if (id) {
          semua.push({ id, nama: 'file-' + id.slice(0, 8) + (jenis === 'gambar' ? '.jpg' : '.mp4'), sumber: tautan });
        }
      }
    } catch (e) {
      console.warn('Lewati Drive:', tautan.slice(0, 50), e.message);
    }
  }

  if (!semua.length) {
    throw new Error(jenis === 'gambar'
      ? 'Tidak ada berkas gambar di semua Google Drive yang diberikan'
      : 'Tidak ada berkas video di semua Google Drive yang diberikan');
  }

  semua.sort((a, b) => String(a.nama || '').localeCompare(String(b.nama || ''), undefined, { numeric: true, sensitivity: 'base' }));

  const kunci = 'multi|' + baris.join('|') + '|' + jenis;
  const state = bacaCycle();
  const terakhirNama = (state[kunci] && state[kunci].nama) || '';

  let pilih;
  if (semua.length === 1) {
    pilih = semua[0];
  } else {
    const kandidat = semua.filter(f => f.nama !== terakhirNama);
    const pool = kandidat.length ? kandidat : semua;
    pilih = pool[Math.floor(Math.random() * pool.length)];
  }

  state[kunci] = { indeks: semua.indexOf(pilih), terakhir: Date.now(), nama: pilih.nama, total: semua.length, acak: true };
  tulisCycle(state);

  return { ...pilih, indeks: semua.indexOf(pilih), total: semua.length, urutan: false, banyak: true, acak: true };
}

async function siapkanSumber(sumber, opsi = {}) {
  const info = jenisSumber(sumber);
  const onProgres = opsi.onProgres || null;

  if (info.jenis === 'kosong') throw new Error('Sumber aset belum diisi');

  if (info.jenis === 'lokal') {
    const p = path.resolve(info.path);
    if (!fs.existsSync(p)) throw new Error('Berkas tidak ditemukan di PC: ' + p);
    const st = fs.statSync(p);
    if (!st.isFile()) throw new Error('Bukan berkas: ' + p);
    return { path: p, nama: path.basename(p), ukuran: st.size, jenis: 'lokal', diunduh: false };
  }

  const cache = akarCache();
  if (info.jenis === 'gdrive') {
    // Dukungan multi-drive: jika ada lebih dari satu baris, gabungkan semua file
    const baris = String(sumber || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    if (baris.length > 1) {
      const jenis = String(opsi.jenis || 'video').toLowerCase();
      const pilih = await ambilBerikutnyaDariBanyak(sumber, jenis);
      const ext = (pilih.nama.match(/\.[a-z0-9]+$/i) || ['.mp4'])[0];
      const tujuan = path.join(cache, 'gdrive-' + namaAman(pilih.id) + ext);
      if (fs.existsSync(tujuan) && fs.statSync(tujuan).size > 1024 && opsi.pakaiCache !== false) {
        return {
          path: tujuan, nama: pilih.nama || path.basename(tujuan),
          ukuran: fs.statSync(tujuan).size, jenis: 'gdrive-multi',
          diunduh: false, dariCache: true, acakDari: pilih.total, id: pilih.id
        };
      }
      if (onProgres) onProgres(0, 0, 0);
      const r = await unduhGDrive(pilih.id, tujuan, onProgres);
      return {
        ...r, nama: pilih.nama || path.basename(tujuan), jenis: 'gdrive-multi',
        diunduh: true, acakDari: pilih.total, id: pilih.id
      };
    }

    // Deteksi folder: kalau tautan folder, ambil SEMUA berkas yang cocok lalu acak satu
    const idFolder = idFolderGDrive(sumber);
    if (idFolder) {
      const jenis = String(opsi.jenis || 'video').toLowerCase(); // video atau gambar
      const daftar = await daftarFolderGDrive(idFolder, { hanyaGambar: jenis === 'gambar', maks: 500 });
      const filterFn = jenis === 'gambar'
        ? (f) => /\.(jpe?g|png|webp|gif|bmp|tiff?)$/i.test(f.nama || '')
        : (f) => /\.(mp4|mkv|webm|mov|avi|m4v|flv|wmv)$/i.test(f.nama || '');
      const cocok = daftar.filter(filterFn);
      if (!cocok.length) {
        throw new Error(jenis === 'gambar'
          ? 'Tidak ada berkas gambar di folder Google Drive itu'
          : 'Tidak ada berkas video di folder Google Drive itu');
      }
      // Urut berurutan (cycle) bukan acak
      const hasilUrut = await ambilBerikutnyaDariFolder(idFolder, jenis);
      const pilih = hasilUrut;
      const ext = (pilih.nama.match(/\.[a-z0-9]+$/i) || ['.mp4'])[0];
      const tujuan = path.join(cache, 'gdrive-' + namaAman(pilih.id) + ext);
      if (fs.existsSync(tujuan) && fs.statSync(tujuan).size > 1024 && opsi.pakaiCache !== false) {
        return {
          path: tujuan, nama: pilih.nama || path.basename(tujuan),
          ukuran: fs.statSync(tujuan).size, jenis: 'gdrive-folder',
          diunduh: false, dariCache: true, acakDari: cocok.length, id: pilih.id
        };
      }
      if (onProgres) onProgres(0, 0, 0);
      const r = await unduhGDrive(pilih.id, tujuan, onProgres);
      return {
        ...r, nama: pilih.nama || path.basename(tujuan), jenis: 'gdrive-folder',
        diunduh: true, acakDari: cocok.length, id: pilih.id
      };
    }

    // Berkas tunggal
    if (!info.id) throw new Error('ID Google Drive tidak terbaca dari tautan itu');
    const tujuan = path.join(cache, 'gdrive-' + namaAman(info.id) + '.mp4');
    if (fs.existsSync(tujuan) && fs.statSync(tujuan).size > 1024 && opsi.pakaiCache !== false) {
      return { path: tujuan, nama: path.basename(tujuan), ukuran: fs.statSync(tujuan).size, jenis: 'gdrive', diunduh: false, dariCache: true };
    }
    if (onProgres) onProgres(0, 0, 0);
    const r = await unduhGDrive(info.id, tujuan, onProgres);
    return { ...r, nama: path.basename(tujuan), jenis: 'gdrive', diunduh: true };
  }

  // tautan langsung
  const nama = namaAman(path.basename(new URL(info.tautan).pathname) || 'unduhan.mp4');
  const tujuan = path.join(cache, 'url-' + nama);
  if (fs.existsSync(tujuan) && fs.statSync(tujuan).size > 1024 && opsi.pakaiCache !== false) {
    return { path: tujuan, nama, ukuran: fs.statSync(tujuan).size, jenis: 'url', diunduh: false, dariCache: true };
  }
  if (onProgres) onProgres(0, 0, 0);
  const r = await unduhUrl(info.tautan, tujuan, onProgres);
  return { ...r, nama, jenis: 'url', diunduh: true };
}

// ═══════════════════════════════════════════════════════════════════════
//  THUMBNAIL — daftar isi folder Google Drive
//
//  Permintaan user (poin 2): "form thumbnail support single dan random
//  by folder dan support gdrive file/folder".
//
//  Untuk mode "random dari folder GDrive" kita perlu daftar berkas di
//  dalam folder tersebut. Google Drive tidak punya endpoint publik tanpa
//  OAuth, TAPI halaman `embeddedfolderview` bisa dibaca siapa saja selama
//  folder di-share "Anyone with the link". Itulah yang dipakai di sini —
//  jadi TIDAK perlu OAuth/token tambahan.
// ═══════════════════════════════════════════════════════════════════════

const EKST_GAMBAR = ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.tif', '.tiff'];

/** Ambil ID folder dari tautan Google Drive folder. */
function idFolderGDrive(tautan) {
  const s = String(tautan || '').trim();
  if (!s) return null;
  let m;
  m = s.match(/\/folders\/([A-Za-z0-9_-]{10,})/); if (m) return m[1];
  m = s.match(/\/drive\/u\/\d+\/folders\/([A-Za-z0-9_-]{10,})/); if (m) return m[1];
  m = s.match(/[?&]id=([A-Za-z0-9_-]{10,})/); if (m) return m[1];
  m = s.match(/^([A-Za-z0-9_-]{20,})$/); if (m) return m[1];
  return null;
}

/** True kalau nama berkas berekstensi gambar. */
function namaGambar(nama) {
  const n = String(nama || '').toLowerCase();
  return EKST_GAMBAR.some(e => n.endsWith(e));
}

/**
 * Daftar berkas gambar di dalam folder Google Drive publik.
 *
 * @param {string} folderId
 * @param {{hanyaGambar?:boolean, maks?:number}} [opsi]
 * @returns {Promise<Array<{id:string,nama:string}>>}
 */
async function daftarFolderGDrive(folderId, opsi = {}) {
  const hanyaGambar = opsi.hanyaGambar !== false;
  const maks = Math.max(1, Math.min(Number(opsi.maks) || 500, 2000));
  const id = idFolderGDrive(folderId);
  if (!id) throw new Error('ID folder Google Drive tidak terbaca dari tautan itu');

  // Coba beberapa variasi URL karena Google kadang mengembalikan 404/403
  // pada embeddedfolderview tergantung resourcekey / user-agent / redirect.
  const kandidat = [
    `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(id)}#list`,
    `https://drive.google.com/u/0/embeddedfolderview?id=${encodeURIComponent(id)}#list`,
    `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(id)}&usp=sharing#list`,
    `https://drive.google.com/drive/folders/${encodeURIComponent(id)}?usp=sharing`,
  ];

  let html = null;
  let statusTerakhir = 0;
  let errorTerakhir = null;

  for (const url of kandidat) {
    try {
      const res = await ikuti(url);
      statusTerakhir = res.statusCode || 0;
      if (res.statusCode >= 400) {
        res.resume();
        errorTerakhir = new Error('HTTP ' + res.statusCode);
        continue;
      }
      html = (await bacaSemua(res)).toString('utf8');
      if (html && html.length > 200) break;
    } catch (e) {
      errorTerakhir = e;
    }
  }

  if (!html) {
    throw new Error('Folder Google Drive tidak bisa dibaca' + (statusTerakhir ? ' (HTTP ' + statusTerakhir + ')' : '') +
      '. Pastikan folder di-share "Anyone with the link" dan coba ulang.');
  }

  if (/Sorry, unable to open the file|You need access|request access|You need permission/i.test(html)) {
    throw new Error('Folder Google Drive tidak bisa diakses publik — ubah izin menjadi "Anyone with the link"');
  }

  // Halaman ini menyusun tiap berkas sebagai blok "flip-entry" yang
  // memuat id-nya di atribut dan namanya di judul. Ambil berpasangan.
  const keluar = [];
  const terlihat = new Set();
  const reBlok = /flip-entry[\s\S]{0,800}?\/file\/d\/([A-Za-z0-9_-]{10,})[\s\S]{0,800}?flip-entry-title[^>]*>([\s\S]{0,400}?)<\//gi;
  let m;
  while ((m = reBlok.exec(html)) !== null) {
    const fid = m[1];
    if (terlihat.has(fid)) continue;
    const nama = bukaEntitasRingkas(m[2]).trim();
    if (hanyaGambar && !namaGambar(nama)) continue;
    terlihat.add(fid);
    keluar.push({ id: fid, nama: nama || ('berkas-' + fid.slice(0, 8)) });
    if (keluar.length >= maks) break;
  }

  // Cadangan: kumpulkan semua /file/d/ID yang muncul
  if (!keluar.length) {
    const reId = /\/file\/d\/([A-Za-z0-9_-]{10,})/g;
    while ((m = reId.exec(html)) !== null) {
      const fid = m[1];
      if (terlihat.has(fid)) continue;
      terlihat.add(fid);
      keluar.push({ id: fid, nama: '' });
      if (keluar.length >= maks) break;
    }
  }

  if (!keluar.length) {
    throw new Error('Tidak ada berkas di folder itu (atau folder kosong / tidak publik)');
  }
  return keluar;
}

/** Buka beberapa entitas HTML seperlunya (tanpa impor modul teks). */
function bukaEntitasRingkas(t) {
  return String(t == null ? '' : t)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
}


// ── Pengurutan berurutan (cycle) per folder Google Drive ───────────────
// Menyimpan indeks terakhir yang dipakai agar event berikutnya lanjut ke file berikutnya
// (1→2→3→1→2…), bukan acak.
const CYCLE_FILE = 'gdrive-cycle.json';

function jalurCycle() {
  return path.join(akarCache(), CYCLE_FILE);
}

function bacaCycle() {
  try {
    const p = jalurCycle();
    if (!fs.existsSync(p)) return {};
    return JSON.parse(fs.readFileSync(p, 'utf8')) || {};
  } catch (_) { return {}; }
}

function tulisCycle(data) {
  try {
    fs.writeFileSync(jalurCycle(), JSON.stringify(data, null, 2));
  } catch (_) {}
}

/**
 * Ambil file berikutnya secara berurutan dari folder GDrive.
 * @param {string} folderIdOrLink
 * @param {'video'|'gambar'} jenis
 * @returns {Promise<{id,nama,indeks,total,urutan:boolean}>}
 */
async function ambilBerikutnyaDariFolder(folderIdOrLink, jenis = 'video') {
  const idFolder = idFolderGDrive(folderIdOrLink);
  if (!idFolder) throw new Error('ID folder tidak terbaca');

  const daftar = await daftarFolderGDrive(idFolder, { hanyaGambar: jenis === 'gambar', maks: 500 });
  const filterFn = jenis === 'gambar'
    ? (f) => /\.(jpe?g|png|webp|gif|bmp|tiff?)$/i.test(f.nama || '')
    : (f) => /\.(mp4|mkv|webm|mov|avi|m4v|flv|wmv)$/i.test(f.nama || '');
  let cocok = daftar.filter(filterFn);
  // Urutkan stabil berdasarkan nama supaya 1,2,3 tetap konsisten
  cocok.sort((a, b) => String(a.nama || '').localeCompare(String(b.nama || ''), undefined, { numeric: true, sensitivity: 'base' }));

  if (!cocok.length) {
    throw new Error(jenis === 'gambar'
      ? 'Tidak ada berkas gambar di folder Google Drive itu'
      : 'Tidak ada berkas video di folder Google Drive itu');
  }

  // Acak murni (bukan urut) supaya user bisa verifikasi bahwa file benar-benar berbeda
  // setiap hari / setiap event. Tetap hindari memilih file yang sama dua kali berturut-turut jika memungkinkan.
  const kunci = idFolder + '|' + jenis;
  const state = bacaCycle();
  const terakhirNama = (state[kunci] && state[kunci].nama) || '';

  let pilih;
  if (cocok.length === 1) {
    pilih = cocok[0];
  } else {
    // Filter yang bukan terakhir, lalu pilih acak
    const kandidat = cocok.filter(f => f.nama !== terakhirNama);
    const pool = kandidat.length ? kandidat : cocok;
    pilih = pool[Math.floor(Math.random() * pool.length)];
  }

  state[kunci] = { indeks: cocok.indexOf(pilih), terakhir: Date.now(), nama: pilih.nama, acak: true };
  tulisCycle(state);

  return { ...pilih, indeks: cocok.indexOf(pilih), total: cocok.length, urutan: false, acak: true };
}

function bersihkanCache() {
  const d = akarCache();
  let jumlah = 0, byte = 0;
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    try {
      const st = fs.statSync(p);
      if (st.isFile()) { byte += st.size; fs.unlinkSync(p); jumlah++; }
    } catch (_) {}
  }
  return { jumlah, ukuranMB: Math.round(byte / 1048576 * 10) / 10 };
}

function infoCache() {
  const d = akarCache();
  let byte = 0, jumlah = 0;
  try {
    for (const f of fs.readdirSync(d)) {
      try { const st = fs.statSync(path.join(d, f)); if (st.isFile()) { byte += st.size; jumlah++; } } catch (_) {}
    }
  } catch (_) {}
  return { folder: d, jumlah, ukuranMB: Math.round(byte / 1048576 * 10) / 10 };
}

module.exports = {
  setAkar, akarCache, idGDrive, jenisSumber, siapkanSumber,
  unduhGDrive, unduhUrl, bersihkanCache, infoCache,
  // Thumbnail (poin 2)
  idFolderGDrive, namaGambar, daftarFolderGDrive, EKST_GAMBAR,
  ambilBerikutnyaDariFolder
};
