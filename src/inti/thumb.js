// ═══════════════════════════════════════════════════════════
//  YTmads Studio — THUMBNAIL (gambar sampul siaran)
//
//  Permintaan user (poin 2): "tambahkan form thumbnail support single
//  dan random by folder dan support gdrive file/folder".
//
//  Empat mode sumber:
//    • single        → satu berkas gambar di PC
//    • folder        → SATU berkas dipilih ACAK dari folder di PC
//    • gdrive-file   → satu berkas gambar dari tautan Google Drive
//    • gdrive-folder → SATU berkas dipilih ACAK dari folder Google Drive
//
//  Kenapa mode "acak" penting: tiap kali siaran baru disiapkan, YouTube
//  memakai gambar berbeda → tidak terlihat seperti siaran yang sama terus.
//
//  Dasar hukum (dokumentasi resmi YouTube Data API v3):
//    POST https://www.googleapis.com/upload/youtube/v3/thumbnails/set
//      • parameter wajib : videoId
//      • media           : image/jpeg, image/png, application/octet-stream
//      • ukuran maks     : 50 MB
//      • scope           : youtube.force-ssl  (sudah diminta saat login)
//      • kuota           : ±50 unit per panggilan
//      • kanal harus sudah TERVERIFIKASI untuk bisa memakai sampul kustom
//
//  Catatan penting: `id` broadcast = `id` video. Jadi sampul dipasang
//  memakai id broadcast yang dikembalikan liveBroadcasts.insert.
// ═══════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');
const gdrive = require('./gdrive');

// Batas resmi menurut dokumentasi thumbnails.set
const MAKS_BYTE = 50 * 1024 * 1024;

// ── Bantu ─────────────────────────────────────────────────────────────

/** Peta ekstensi → MIME yang DITERIMA API (selain ini → octet-stream). */
function mimeUntuk(nama) {
  const n = String(nama || '').toLowerCase();
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  if (n.endsWith('.png')) return 'image/png';
  // API hanya menerima jpeg/png/octet-stream; webp dll dikirim apa adanya
  // supaya YouTube sendiri yang memutuskan (biasanya diterima).
  return 'application/octet-stream';
}

/** Daftar berkas gambar di sebuah folder lokal. */
function gambarDiFolder(folder) {
  const f = path.resolve(String(folder || '').trim());
  if (!fs.existsSync(f)) throw new Error('Folder tidak ditemukan: ' + f);
  if (!fs.statSync(f).isDirectory()) throw new Error('Bukan folder: ' + f);
  return fs.readdirSync(f)
    .map(n => path.join(f, n))
    .filter(p => {
      try {
        const st = fs.statSync(p);
        return st.isFile() && gdrive.namaGambar(p) && st.size > 0;
      } catch (_) { return false; }
    });
}

/** Pilih satu elemen acak dari array (aman untuk array kosong). */
function acak(arr) {
  if (!Array.isArray(arr) || !arr.length) return null;
  return arr[Math.floor(Math.random() * arr.length)];
}

// ── Pemilihan berkas sumber ───────────────────────────────────────────

/**
 * Tentukan berkas gambar mana yang akan dipakai, lalu pastikan berkasnya
 * ada di PC (unduh dulu kalau sumbernya Google Drive).
 *
 * @param {object} opsi
 * @param {'single'|'folder'|'gdrive-file'|'gdrive-folder'|''} opsi.mode
 * @param {string} [opsi.berkas]   untuk mode single
 * @param {string} [opsi.folder]   untuk mode folder (PC)
 * @param {string} [opsi.tautan]   untuk mode gdrive-file / gdrive-folder
 * @param {(persen:number, sudah:number, total:number)=>void} [opsi.onProgres]
 * @returns {Promise<{path:string,nama:string,ukuran:number,asal:string,dariCache:boolean,daftar?:number}>}
 */
async function pilihThumbnail(opsi = {}) {
  let mode = String(opsi.mode || '').trim();

  if (!mode) throw new Error('Mode thumbnail belum dipilih');
  // Mode unggah dari panel web = berkas yang sudah ada di server
  if (mode === 'unggah') mode = 'single';

  // ── Mode 1: satu berkas di PC ───────────────────────────────────────
  if (mode === 'single') {
    const p = path.resolve(String(opsi.berkas || '').trim());
    if (!opsi.berkas) throw new Error('Berkas thumbnail belum dipilih');
    if (!fs.existsSync(p)) throw new Error('Berkas thumbnail tidak ditemukan: ' + p);
    const st = fs.statSync(p);
    if (!st.isFile()) throw new Error('Bukan berkas: ' + p);
    if (!gdrive.namaGambar(p)) {
      throw new Error('Format gambar tidak didukung (pakai JPG atau PNG): ' + path.basename(p));
    }
    periksaUkuran(st.size, path.basename(p));
    return { path: p, nama: path.basename(p), ukuran: st.size, asal: 'berkas PC', dariCache: false };
  }

  // ── Mode 2: acak dari folder di PC ──────────────────────────────────
  if (mode === 'folder') {
    const daftar = gambarDiFolder(opsi.folder);
    if (!daftar.length) throw new Error('Tidak ada berkas gambar (JPG/PNG) di folder: ' + opsi.folder);
    const p = acak(daftar);
    const st = fs.statSync(p);
    periksaUkuran(st.size, path.basename(p));
    return {
      path: p, nama: path.basename(p), ukuran: st.size,
      asal: `acak dari folder PC (${daftar.length} gambar)`, dariCache: false, daftar: daftar.length
    };
  }

  // ── Mode 3: satu berkas dari Google Drive ───────────────────────────
  if (mode === 'gdrive-file') {
    const id = gdrive.idGDrive(opsi.tautan);
    if (!id) throw new Error('Tautan berkas Google Drive tidak terbaca');
    const tujuan = path.join(folderThumb(), 'gd-' + id + ekstensiDari(opsi.tautan, '.jpg'));
    const adaCache = fs.existsSync(tujuan) && fs.statSync(tujuan).size > 0;
    if (!adaCache) {
      if (opsi.onProgres) opsi.onProgres(0, 0, 0);
      await gdrive.unduhGDrive(id, tujuan, opsi.onProgres);
    }
    const st = fs.statSync(tujuan);
    periksaUkuran(st.size, path.basename(tujuan));
    return {
      path: tujuan, nama: path.basename(tujuan), ukuran: st.size,
      asal: 'berkas Google Drive', dariCache: adaCache
    };
  }

  // ── Mode 4: berurutan dari folder Google Drive ──────────────────────
  if (mode === 'gdrive-folder') {
    if (!opsi.tautan) throw new Error('Tautan folder Google Drive belum diisi');
    // Urut berurutan (cycle) dari folder
    const pilih = await gdrive.ambilBerikutnyaDariFolder(opsi.tautan, 'gambar');
    if (!pilih || !pilih.id) throw new Error('Tidak ada gambar di folder Google Drive');
    const tujuan = path.join(folderThumb(), 'gd-' + pilih.id + ekstensiDari(pilih.nama, '.jpg'));
    const adaCache = fs.existsSync(tujuan) && fs.statSync(tujuan).size > 0;
    if (!adaCache) {
      if (opsi.onProgres) opsi.onProgres(0, 0, 0);
      await gdrive.unduhGDrive(pilih.id, tujuan, opsi.onProgres);
    }
    if (!fs.existsSync(tujuan)) throw new Error('Gagal mengunduh gambar dari Google Drive');
    const st = fs.statSync(tujuan);
    periksaUkuran(st.size, pilih.nama || path.basename(tujuan));
    return {
      path: tujuan, nama: pilih.nama || path.basename(tujuan), ukuran: st.size,
      asal: `urut dari folder Google Drive (${pilih.total || '?'} gambar, ke-${(pilih.indeks || 0) + 1})`,
      dariCache: adaCache, daftar: pilih.total || 0
    };
  }

  throw new Error('Mode thumbnail tidak dikenal: ' + mode);
}

function periksaUkuran(byte, nama) {
  if (byte > MAKS_BYTE) {
    throw new Error(`Ukuran gambar ${Math.round(byte / 1048576 * 10) / 10} MB melebihi batas 50 MB: ${nama}`);
  }
}

function ekstensiDari(teks, bawaan) {
  const m = String(teks || '').match(/\.(jpe?g|png|webp|bmp|gif|tiff?)\b/i);
  return m ? '.' + m[1].toLowerCase() : bawaan;
}

function folderThumb() {
  const d = path.join(gdrive.akarCache(), 'thumb');
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  return d;
}

// ── Pasang sampul ke YouTube ──────────────────────────────────────────

/**
 * Pasang sampul ke video siaran lewat thumbnails.set.
 *
 * @param {string} channelId
 * @param {string} videoId  = id broadcast
 * @param {object} opsi     sama dengan pilihThumbnail()
 * @returns {Promise<{ok:boolean,terpasang:boolean,alasan:string,nama:string,asal:string,ukuran:number}>}
 */
async function pasangThumbnail(channelId, videoId, opsi = {}) {
  const hasil = {
    ok: false, terpasang: false, alasan: '', nama: '', asal: '', ukuran: 0, videoId: videoId || ''
  };
  if (!videoId) { hasil.alasan = 'id video siaran tidak ada'; return hasil; }
  if (!channelId) { hasil.alasan = 'channel tidak diketahui'; return hasil; }

  // 1) Siapkan berkas lokal (unduh kalau dari Drive).
  // Untuk retry siaran yang sama, pakai berkas yang SUDAH dipilih pada
  // percobaan pertama. Ini penting untuk mode folder/GDrive-folder: retry
  // tidak boleh mengacak gambar baru lagi dan mengganti pilihan user.
  let berkas;
  try {
    const jalurTerpilih = String(opsi._pathTerpilih || '').trim();
    if (jalurTerpilih) {
      const p = path.resolve(jalurTerpilih);
      if (!fs.existsSync(p)) throw new Error('Berkas thumbnail terpilih tidak ditemukan: ' + p);
      const st = fs.statSync(p);
      if (!st.isFile()) throw new Error('Berkas thumbnail terpilih bukan berkas: ' + p);
      if (!gdrive.namaGambar(p)) throw new Error('Berkas thumbnail terpilih bukan gambar yang didukung: ' + path.basename(p));
      periksaUkuran(st.size, path.basename(p));
      berkas = { path: p, nama: path.basename(p), ukuran: st.size, asal: 'pilihan yang sama (retry)', dariCache: true };
    } else {
      berkas = await pilihThumbnail(opsi);
    }
  } catch (e) {
    hasil.alasan = e.message;
    return hasil;
  }
  hasil.nama = berkas.nama;
  hasil.asal = berkas.asal;
  hasil.ukuran = berkas.ukuran;

  // 2) Ambil token channel
  let accessToken = '';
  try {
    const tokenMod = require('./token');
    ({ accessToken } = await tokenMod.tokenAkses(channelId));
  } catch (e) {
    hasil.alasan = 'token tidak bisa diambil: ' + e.message;
    return hasil;
  }
  if (!accessToken) { hasil.alasan = 'channel belum login (tidak ada token)'; return hasil; }

  // 3) Pastikan format diterima YouTube (JPG/PNG). WEBP/GIF dikonversi.
  let jalurKirim = berkas.path;
  let namaKirim = berkas.nama;
  try {
    const siap = await pastikanFormatYt(berkas.path, berkas.nama);
    jalurKirim = siap.path;
    namaKirim = siap.nama;
  } catch (e) {
    hasil.alasan = 'gambar tidak bisa disiapkan: ' + e.message;
    return hasil;
  }

  let buf;
  try {
    buf = fs.readFileSync(jalurKirim);
  } catch (e) {
    hasil.alasan = 'gambar tidak bisa dibaca: ' + e.message;
    return hasil;
  }

  const url = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set' +
    '?uploadType=media&videoId=' + encodeURIComponent(videoId);

  const unggahSekali = async (token) => {
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': mimeUntuk(namaKirim),
        'Content-Length': String(buf.length)
      },
      body: buf
    });
    const teks = await r.text();
    let j = {};
    try { j = JSON.parse(teks); } catch (_) {}
    return { r, j, teks };
  };

  // PENTING: jangan pernah menahan pembuatan/awal siaran hanya karena
  // thumbnail belum siap di endpoint YouTube. Satu percobaan dilakukan
  // SEKETIKA. Jika video belum terpropagasi (404 videoNotFound), live.js
  // akan mengulangnya di background tanpa menghentikan live.
  try {
    const kred = require('./kredensial');
    await kred.denganRolling(channelId, async ({ accessToken: tokenPakai }) => {
      const { r, j, teks } = await unggahSekali(tokenPakai);
      if (!r.ok) {
        const p = (j.error && j.error.message) || teks.slice(0, 500);
        const e = new Error(terangkan(r.status, p));
        e.kode = r.status;
        e.detailYouTube = p;
        // Bawa alasan resmi YouTube supaya denganRolling bisa membedakan 403 khusus
        // channel (belum terverifikasi / izin) dari 403 tingkat proyek (kuota).
        try { e.youtubeReason = String((j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || ''); } catch (_) {}
        e.body = j;
        throw e;
      }
      if (!j || !j.items || !j.items.length) {
        const e = new Error('YouTube menerima permintaan tetapi tidak mengembalikan resource thumbnail.');
        e.kode = 200;
        throw e;
      }
      // Simpan URL thumbnail yang benar-benar dikembalikan YouTube untuk
      // ditampilkan di log/debug. Response thumbnails.set adalah bukti
      // bahwa resource thumbnail sudah diterima API.
      const t = j.items[0] && j.items[0].default;
      hasil.thumbnailUrl = (t && t.url) || '';
      hasil.youtubeResource = j.items[0] || null;
      return true;
    });
    try { require('./kredensial').catat(channelId, 'thumbnails.set'); } catch (_) {}
    hasil.ok = true;
    hasil.terpasang = true;
    hasil.alasan = 'sampul diterima YouTube';
    hasil.nama = namaKirim;
    hasil.percobaan = 1;
    // Jalur final disimpan oleh live.js supaya semua retry memakai gambar
    // yang sama. Untuk sumber GDrive, ini juga merupakan file cache lokal.
    hasil.jalurTerpilih = berkas.path;
    return hasil;
  } catch (e) {
    hasil.alasan = e.message || 'gagal menghubungi YouTube';
    hasil.kode = e.kode || null;
    hasil.detailYouTube = e.detailYouTube || '';
    return hasil;
  }
}

// Batas nyata thumbnails.set = 2 MB (angka 50 MB di dokumen lama keliru) → gambar lebih besar
// dikecilkan otomatis, bukan dibiarkan ditolak YouTube.
const MAKS_BYTE_YT = 1900 * 1024;

/** Konversi WEBP/GIF/BMP ke JPG, dan kecilkan gambar > 2 MB, agar thumbnails.set tidak ditolak. */
async function pastikanFormatYt(jalur, nama) {
  const n = String(nama || jalur || '').toLowerCase();
  const formatOk = n.endsWith('.jpg') || n.endsWith('.jpeg') || n.endsWith('.png');
  let ukuran = 0;
  try { ukuran = fs.statSync(jalur).size; } catch (_) {}
  if (formatOk && ukuran <= MAKS_BYTE_YT) {
    return { path: jalur, nama: path.basename(jalur) };
  }
  // Hasil konversi disimpan dengan nama tetap (hash) supaya retry/hari berikutnya tidak mengulang kerja.
  const kunci = require('crypto').createHash('sha1').update(jalur + '|' + ukuran).digest('hex').slice(0, 12);
  const cache = path.join(folderThumb(), 'yt-' + kunci + '.jpg');
  if (fs.existsSync(cache) && fs.statSync(cache).size > 0 && fs.statSync(cache).size <= MAKS_BYTE_YT) {
    return { path: cache, nama: path.basename(cache) };
  }
  const { spawnSync } = require('child_process');
  let ffmpeg = 'ffmpeg';
  try {
    const sistem = require('./sistem');
    if (sistem && typeof sistem.ffmpeg === 'function') ffmpeg = sistem.ffmpeg() || ffmpeg;
    else if (sistem && sistem.ffmpegPath) ffmpeg = sistem.ffmpegPath;
  } catch (_) {}
  // Mulai kualitas bagus, turunkan bertahap sampai muat < 2 MB (maks 1280 px lebar, tidak diperbesar).
  let r = null;
  for (const q of ['3', '6', '10', '16']) {
    r = spawnSync(ffmpeg, [
      '-y', '-i', jalur, '-frames:v', '1',
      '-vf', "scale='min(1280,iw)':-2", '-q:v', q, cache
    ], { encoding: 'utf8', timeout: 30000 });
    if (r.status === 0 && fs.existsSync(cache) && fs.statSync(cache).size > 0 && fs.statSync(cache).size <= MAKS_BYTE_YT) {
      return { path: cache, nama: path.basename(cache) };
    }
  }
  // Konversi gagal tapi format asli sudah JPG/PNG: kirim apa adanya (biar YouTube yang memutuskan).
  if (formatOk) return { path: jalur, nama: path.basename(jalur) };
  throw new Error('Konversi gambar gagal. Pakai JPG atau PNG. ' + String((r && r.stderr) || '').slice(0, 160));
}

/** Ubah galat API jadi kalimat yang bisa ditindaklanjuti pengguna. */
function terangkan(kode, pesan) {
  const p = String(pesan || '');
  if (/not verified|unverified|channel.*verif/i.test(p)) {
    return 'Kanal belum terverifikasi — verifikasi kanal dulu di youtube.com/verify untuk memakai sampul kustom';
  }
  if (/permission|forbidden|insufficient/i.test(p)) {
    return `Izin ditolak YouTube (HTTP ${kode}) — pastikan login ulang channel ini agar scope youtube.force-ssl ikut. Pesan: ${p}`;
  }
  if (/too small|minimu|dimension|resolution/i.test(p)) {
    return `Ukuran gambar tidak diterima YouTube (minimal 640x360, disarankan 1280x720). Pesan: ${p}`;
  }
  return `YouTube API ${kode}: ${p}`;
}

module.exports = {
  MAKS_BYTE,
  pilihThumbnail,
  pasangThumbnail,
  gambarDiFolder,
  mimeUntuk,
  folderThumb,
  terangkan
};
