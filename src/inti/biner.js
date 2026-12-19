// ═══════════════════════════════════════════════════════════
//  YTmads Studio — PEMERIKSA BINER (poin 8)
//
//  Kenapa berkas ini ada:
//  Dulu pemilihan ffmpeg/ffprobe hanya memakai fs.existsSync(). Akibatnya
//  berkas .exe yang ADA tapi TIDAK BISA DIJALANKAN (rusak, dipotong
//  antivirus, atau biner Linux yang tidak punya izin eksekusi) tetap
//  dipilih. Rantai akibatnya panjang dan menyesatkan:
//
//    ffprobe dipilih tapi gagal jalan
//      → kelayakan berkas sumber tidak diketahui
//      → siaran dialihkan ke ENCODE ULANG yang berat
//      → video CBR milik user tidak lagi di-copy (padahal justru itu
//        yang membuat siaran ringan)
//
//  Jadi "ada" di sini HARUS berarti "benar-benar bisa dijalankan".
//  Pengujiannya: jalankan biner dengan `-version` sekali, lalu hasilnya
//  di-cache per jalur supaya tidak diulang-ulang.
// ═══════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// jalur biner -> boolean
const _cache = new Map();
// jalur biner -> versi singkat (mis. "6.1.1") untuk ditampilkan di log/UI
const _versi = new Map();

/**
 * Apakah biner ini benar-benar bisa dijalankan?
 * @param {string} bin jalur berkas (absolut) atau nama perintah di PATH
 * @returns {boolean}
 */
function bisaJalankan(bin) {
  if (!bin) return false;
  if (_cache.has(bin)) return _cache.get(bin);

  let ok = false;
  try {
    const absolut = path.isAbsolute(bin);
    if (absolut && !fs.existsSync(bin)) {
      ok = false;
    } else {
      // Di Linux/macOS berkas .exe bisa ada tapi tanpa izin eksekusi —
      // ini justru kasus yang paling sering bikin bug di atas.
      if (absolut && process.platform !== 'win32') {
        try { fs.accessSync(bin, fs.constants.X_OK); }
        catch (_) { _cache.set(bin, false); return false; }
      }
      const keluaran = execFileSync(bin, ['-version'], {
        timeout: 10000, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']
      });
      ok = true;
      // ambil versi untuk ditampilkan (baris pertama, mis. "ffmpeg version 6.1.1")
      const m = /version\s+([0-9][0-9a-zA-Z.\-]*)/.exec(String(keluaran || '').split('\n')[0] || '');
      if (m) _versi.set(bin, m[1]);
    }
  } catch (_) {
    ok = false;
  }

  _cache.set(bin, ok);
  return ok;
}

/** Versi biner kalau pernah diperiksa (string kosong kalau belum/tidak ada). */
function versiBiner(bin) {
  if (!bin) return '';
  if (!_versi.has(bin)) bisaJalankan(bin);
  return _versi.get(bin) || '';
}

/** Ringkasan singkat untuk log: "6.1.1 (bisa)" / "TIDAK BISA DIJALANKAN". */
function ringkas(bin) {
  return bisaJalankan(bin) ? `${versiBiner(bin) || 'ok'}` : 'TIDAK BISA DIJALANKAN';
}

/** Buang cache (dipakai kalau user mengganti berkas ffmpeg tanpa restart). */
function lupakanCache() { _cache.clear(); _versi.clear(); }

module.exports = { bisaJalankan, versiBiner, ringkas, lupakanCache };
