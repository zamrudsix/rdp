// ═══════════════════════════════════════════
//  Penjelajah Berkas — pengganti dialog.openVideo milik Electron
//  Dipakai saat aplikasi dijalankan lewat browser (profil Chrome),
//  karena browser tidak bisa membaca path berkas dari <input type="file">.
// ═══════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

// Ekstensi yang dianggap berkas video
const EKSTENSI_VIDEO = new Set([
  '.mp4', '.mkv', '.mov', '.avi', '.webm', '.flv', '.m4v',
  '.mpg', '.mpeg', '.ts', '.m2ts', '.wmv', '.3gp', '.ogv'
]);

const EKSTENSI_GAMBAR = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif']);

function daftarDrive() {
  // Windows: tampilkan drive yang ada (C:, D:, ...)
  if (process.platform !== 'win32') return [];
  const hasil = [];
  for (let i = 67; i <= 90; i++) { // 'C'..'Z'
    const d = String.fromCharCode(i) + ':\\';
    try { if (fs.existsSync(d)) hasil.push(d); } catch (_) { /* lewati */ }
  }
  return hasil;
}

function folderAwal() {
  const kandidat = [
    process.env.YTMADS_VIDEO_DIR,
    path.join(os.homedir(), 'Videos'),
    path.join(os.homedir(), 'Downloads'),
    os.homedir()
  ];
  for (const k of kandidat) {
    try { if (k && fs.existsSync(k) && fs.statSync(k).isDirectory()) return k; } catch (_) { /* lanjut */ }
  }
  return os.homedir();
}

/**
 * Menelusuri sebuah folder.
 * @param {string} dir folder yang dibuka (kosong = folder awal)
 * @param {string} mode 'video' atau 'gambar'
 */
function telusuri(dir, mode) {
  const ekstensi = mode === 'gambar' ? EKSTENSI_GAMBAR : EKSTENSI_VIDEO;

  let target = dir && dir.trim() ? path.resolve(dir.trim()) : folderAwal();

  // Kalau yang dikirim justru sebuah berkas, pakai folder induknya
  try {
    const st = fs.statSync(target);
    if (st.isFile()) target = path.dirname(target);
  } catch (_) {
    // Folder tidak ada → kembali ke folder awal
    target = folderAwal();
  }

  let isi;
  try {
    isi = fs.readdirSync(target, { withFileTypes: true });
  } catch (e) {
    return { error: 'Tidak bisa membuka folder: ' + e.message, dir: target, folder: [], berkas: [], drive: daftarDrive() };
  }

  const folder = [];
  const berkas = [];
  for (const ent of isi) {
    if (ent.name.startsWith('.')) continue;
    const penuh = path.join(target, ent.name);
    if (ent.isDirectory()) {
      folder.push({ nama: ent.name, path: penuh });
    } else if (ent.isFile()) {
      const ext = path.extname(ent.name).toLowerCase();
      if (!ekstensi.has(ext)) continue;
      let ukuran = 0;
      try { ukuran = fs.statSync(penuh).size; } catch (_) { /* biarkan 0 */ }
      berkas.push({ nama: ent.name, path: penuh, ukuran });
    }
  }

  folder.sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
  berkas.sort((a, b) => a.nama.localeCompare(b.nama, 'id'));

  const induk = path.dirname(target);
  return {
    dir: target,
    induk: induk === target ? null : induk,
    folder,
    berkas,
    drive: daftarDrive(),
    mode: mode === 'gambar' ? 'gambar' : 'video'
  };
}

/** Cek apakah path berkas benar-benar ada & bisa dibaca (validasi sebelum siaran). */
function periksaBerkas(p) {
  try {
    const st = fs.statSync(p);
    return { ada: st.isFile(), ukuran: st.size };
  } catch (e) {
    return { ada: false, error: e.message };
  }
}

module.exports = { telusuri, periksaBerkas, folderAwal, daftarDrive, EKSTENSI_VIDEO, EKSTENSI_GAMBAR };
