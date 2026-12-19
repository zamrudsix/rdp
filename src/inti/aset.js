// ═══════════════════════════════════════════════════════════════
//  Pustaka ASET (video + thumbnail) — versi WEB
//
//  Tujuan: menyimpan aset dengan rapi di server, tersusun per
//  NAMA CHANNEL, dan nama berkasnya bisa ditentukan sendiri.
//
//      <akar>/aset/<nama channel>/<nama video>.mp4
//      <akar>/aset/<nama channel>/<nama thumbnail>.jpg
//
//  Sumber unduhan: tautan Google Drive (berkas atau folder) maupun
//  tautan langsung (http/https). Tidak ada kredensial yang disimpan.
//
//  Semua unduhan berjalan di latar belakang (pekerjaan) supaya
//  berkas besar tidak membuat halaman menunggu. Halaman memantau
//  kemajuannya lewat progres(id).
// ═══════════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');

const gdrive = require('./gdrive');
const panel = require('./panel');

const AKAR = path.join(__dirname, '..', '..');

const EKST_VIDEO = ['.mp4', '.mkv', '.mov', '.avi', '.webm', '.flv', '.m4v',
  '.mpg', '.mpeg', '.ts', '.m2ts', '.wmv', '.3gp', '.ogv'];
const EKST_GAMBAR = gdrive.EKST_GAMBAR;

const EKST_VIDEO_BAWAAN = '.mp4';
const EKST_GAMBAR_BAWAAN = '.jpg';

// Pekerjaan disimpan sebentar saja di memori (untuk pemantauan progres).
const pekerjaan = new Map();
const UMUR_PEKERJAAN_MS = 6 * 60 * 60 * 1000;   // 6 jam

// ── Folder akar ────────────────────────────────────────────────
function akarAset() {
  let nama = 'aset';
  try {
    const k = panel.bacaKonfig();
    if (k && k.folderAset) nama = String(k.folderAset);
  } catch (_) {}
  const dir = path.isAbsolute(nama) ? nama : path.join(AKAR, nama);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ── Pembersih nama ─────────────────────────────────────────────
/** Nama berkas aman: tanpa path, tanpa karakter aneh. */
function namaAman(nama) {
  const dasar = path.basename(String(nama || 'berkas'));
  const bersih = dasar.replace(/[^\w.\- ()]+/g, '_').replace(/\s+/g, ' ').trim();
  return bersih.replace(/^[.\s]+/, '') || 'berkas';
}

/** Nama channel aman (dipakai sebagai nama folder). */
function namaKanalAman(nama) {
  const dasar = String(nama || '').replace(/[\\/]/g, '-');
  const bersih = dasar
    .replace(/\.\.+/g, '-')            // buang '..' (jangan sampai jadi folder aneh)
    .replace(/[^\w.\- ()]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  const akhir = bersih.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (!akhir || akhir === '.' || akhir === '-') return '';
  return akhir;
}

function ekstensi(nama) {
  return path.extname(String(nama || '')).toLowerCase();
}

function jenisBerkas(nama) {
  const e = ekstensi(nama);
  if (EKST_VIDEO.includes(e)) return 'video';
  if (EKST_GAMBAR.includes(e)) return 'gambar';
  return 'lain';
}

/** Tambahkan ekstensi bawaan kalau nama kustom belum punya. */
function lengkapiEkstensi(nama, jenis) {
  const n = String(nama || '').trim();
  if (!n) return '';
  if (ekstensi(n)) return n;
  return n + (jenis === 'gambar' ? EKST_GAMBAR_BAWAAN : EKST_VIDEO_BAWAAN);
}

/** Kalau nama sudah dipakai, tambahkan (1), (2), … */
function namaUnik(dir, nama) {
  const ext = path.extname(nama);
  const inti = path.basename(nama, ext);
  let calon = nama, i = 1;
  while (fs.existsSync(path.join(dir, calon))) {
    calon = `${inti} (${i})${ext}`;
    i++;
  }
  return calon;
}

function pastikanDiDalam(dir, berkas) {
  const a = path.resolve(dir) + path.sep;
  const b = path.resolve(berkas);
  if (!b.startsWith(a)) throw new Error('Jalur berkas tidak sah.');
  return b;
}

function folderKanal(kanal, buat = true) {
  const nama = namaKanalAman(kanal);
  if (!nama) throw new Error('Nama channel belum diisi.');
  const dir = path.join(akarAset(), nama);
  if (buat && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Folder LIVE baru memakai ID channel sebagai bagian dari nama folder agar
// dua channel dengan nama sama TIDAK PERNAH berbagi folder aset.
function folderKanalId(channelId, channelName, buat = true) {
  const id = String(channelId || '').trim().replace(/[^A-Za-z0-9_-]+/g, '_');
  const nama = namaKanalAman(channelName);
  if (!id) throw new Error('ID channel belum diisi.');
  const label = nama ? `${nama}__${id}` : id;
  const dir = path.join(akarAset(), label);
  if (buat && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ── Daftar aset ────────────────────────────────────────────────
function daftarAset() {
  const akar = akarAset();
  const kanal = [];
  let totalUkuran = 0, totalBerkas = 0;

  let masuk = [];
  try {
    masuk = fs.readdirSync(akar, { withFileTypes: true });
  } catch (_) { return { folder: akar, kanal, totalUkuran, totalBerkas }; }

  for (const e of masuk) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const dir = path.join(akar, e.name);
    const berkas = [];
    let ukuranKanal = 0;
    try {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!f.isFile() || f.name.startsWith('.')) continue;
        let ukuran = 0, waktu = 0;
        try {
          const st = fs.statSync(path.join(dir, f.name));
          ukuran = st.size; waktu = st.mtimeMs;
        } catch (_) {}
        berkas.push({ nama: f.name, ukuran, jenis: jenisBerkas(f.name), waktu });
        ukuranKanal += ukuran;
      }
    } catch (_) {}
    berkas.sort((a, b) => (a.jenis === b.jenis ? b.waktu - a.waktu : (a.jenis === 'video' ? -1 : 1)));
    kanal.push({
      nama: e.name,
      berkas,
      jumlah: berkas.length,
      jumlahVideo: berkas.filter(b => b.jenis === 'video').length,
      jumlahGambar: berkas.filter(b => b.jenis === 'gambar').length,
      ukuran: ukuranKanal
    });
    totalUkuran += ukuranKanal;
    totalBerkas += berkas.length;
  }

  kanal.sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
  return { folder: akar, kanal, totalUkuran, totalBerkas };
}

// ── Hapus ──────────────────────────────────────────────────────
function jalurBerkas(kanal, nama) {
  const dir = folderKanal(kanal, false);
  if (!fs.existsSync(dir)) throw new Error('Channel tidak ditemukan.');
  const target = pastikanDiDalam(dir, path.join(dir, namaAman(nama)));
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw new Error('Berkas tidak ditemukan.');
  }
  return target;
}

function hapusBerkas(kanal, nama) {
  const target = jalurBerkas(kanal, nama);
  fs.unlinkSync(target);
  return { nama: path.basename(target) };
}

function daftarBerkasKanal(kanal, buat = false) {
  const nama = namaKanalAman(kanal);
  if (!nama) throw new Error('Nama channel belum diisi.');
  const dir = folderKanal(nama, !!buat);
  const berkas = [];
  if (!fs.existsSync(dir)) return { kanal: nama, folder: dir, berkas };
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!f.isFile() || f.name.startsWith('.')) continue;
    let ukuran = 0, waktu = 0;
    try { const st = fs.statSync(path.join(dir, f.name)); ukuran = st.size; waktu = st.mtimeMs; } catch (_) {}
    berkas.push({ nama: f.name, path: path.join(dir, f.name), ukuran, jenis: jenisBerkas(f.name), waktu });
  }
  berkas.sort((a,b) => b.waktu - a.waktu);
  return { kanal: nama, folder: dir, berkas };
}

function hapusKanal(kanal) {
  const dir = folderKanal(kanal, false);
  if (!fs.existsSync(dir)) throw new Error('Channel tidak ditemukan.');
  const isi = fs.readdirSync(dir);
  let dihapus = 0;
  for (const f of isi) {
    const p = path.join(dir, f);
    try {
      if (fs.statSync(p).isFile()) { fs.unlinkSync(p); dihapus++; }
    } catch (_) {}
  }
  try { fs.rmdirSync(dir); } catch (_) {}
  return { nama: path.basename(dir), dihapus };
}

// ── Pekerjaan unduh (latar belakang) ───────────────────────────
function buatPekerjaan(kanal, jumlahLangkah) {
  const id = 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const p = {
    id,
    kanal,
    tahap: 'menyiapkan',
    pesan: 'Menyiapkan…',
    persen: 0,
    selesai: false,
    galat: null,
    berkasSelesai: 0,
    jumlahLangkah: Math.max(1, jumlahLangkah),
    hasil: [],
    dibuat: Date.now()
  };
  pekerjaan.set(id, p);
  bersihkanPekerjaanLama();
  return p;
}

function bersihkanPekerjaanLama() {
  const sekarang = Date.now();
  for (const [id, p] of pekerjaan) {
    if (sekarang - p.dibuat > UMUR_PEKERJAAN_MS) pekerjaan.delete(id);
  }
}

function progres(id) {
  const p = pekerjaan.get(String(id || ''));
  if (!p) return null;
  return {
    id: p.id, kanal: p.kanal, tahap: p.tahap, pesan: p.pesan,
    persen: p.persen, selesai: p.selesai, galat: p.galat,
    hasil: p.hasil, berkasSelesai: p.berkasSelesai, jumlahLangkah: p.jumlahLangkah
  };
}

function setPersen(p, bagian) {
  const total = p.jumlahLangkah;
  const dasar = p.berkasSelesai / total;
  const kini = (bagian || 0) / 100 / total;
  p.persen = Math.min(99, Math.round((dasar + kini) * 100));
}

/** Unduh satu sumber (Drive / URL) ke folder kanal dengan nama kustom. */
async function unduhSatu(p, sumber, dir, namaKustom, jenis) {
  const namaAkhir = namaUnik(dir, lengkapiEkstensi(namaKustom, jenis));
  const tujuan = pastikanDiDalam(dir, path.join(dir, namaAkhir));
  const sumberTrim = String(sumber || '').trim();
  let idDrive = null;
  try { idDrive = gdrive.idGDrive(sumberTrim); } catch (_) { idDrive = null; }
  // Hasil pembacaan folder berupa ID berkas polos (bukan URL) — pakai langsung.
  if (!idDrive && /^[A-Za-z0-9_-]{10,}$/.test(sumberTrim)) idDrive = sumberTrim;

  p.pesan = `Mengunduh ${namaAkhir}…`;
  const onProgres = (persen) => setPersen(p, persen);

  if (idDrive) await gdrive.unduhGDrive(idDrive, tujuan, onProgres);
  else await gdrive.unduhUrl(sumberTrim, tujuan, onProgres);

  let ukuran = 0;
  try { ukuran = fs.statSync(tujuan).size; } catch (_) {}
  if (!ukuran) {
    try { fs.unlinkSync(tujuan); } catch (_) {}
    throw new Error(`Berkas ${namaAkhir} kosong / gagal diunduh.`);
  }
  p.berkasSelesai++;
  setPersen(p, 0);
  const hasil = { nama: namaAkhir, ukuran, jenis: jenisBerkas(namaAkhir) };
  p.hasil.push(hasil);
  return hasil;
}

/**
 * Mulai impor aset dari Google Drive.
 *
 * @param {object} opsi
 * @param {string} opsi.kanal       nama channel (jadi nama folder)
 * @param {string} [opsi.video]     tautan berkas video
 * @param {string} [opsi.thumb]     tautan berkas thumbnail
 * @param {string} [opsi.folder]    tautan FOLDER Drive (unduh semua isinya)
 * @param {string} [opsi.namaVideo] nama kustom video
 * @param {string} [opsi.namaThumb] nama kustom thumbnail
 * @returns {{id:string, kanal:string}}
 */
function mulaiImpor(opsi) {
  const kanal = namaKanalAman(opsi && opsi.kanal);
  if (!kanal) throw new Error('Nama channel belum diisi.');

  const folder = String((opsi && opsi.folder) || '').trim();
  const video = String((opsi && opsi.video) || '').trim();
  const thumb = String((opsi && opsi.thumb) || '').trim();

  if (!folder && !video && !thumb) {
    throw new Error('Isi minimal satu tautan (folder, video, atau thumbnail).');
  }

  const p = buatPekerjaan(kanal, 1);

  (async () => {
    try {
      const dir = folderKanal(kanal, true);

      if (folder) {
        // ── Mode folder: unduh semua video & gambar di dalamnya ──
        p.tahap = 'membaca-folder';
        p.pesan = 'Membaca isi folder Google Drive…';
        const idFolder = gdrive.idFolderGDrive(folder);
        if (!idFolder) throw new Error('Tautan folder Google Drive tidak terbaca.');

        const isi = await gdrive.daftarFolderGDrive(idFolder, { hanyaGambar: false, maks: 1000 });
        const daftarVideo = isi.filter(f => EKST_VIDEO.includes(ekstensi(f.nama)));
        const daftarGambar = isi.filter(f => EKST_GAMBAR.includes(ekstensi(f.nama)));

        if (!daftarVideo.length && !daftarGambar.length) {
          throw new Error('Tidak ada berkas video/gambar di folder itu (atau folder tidak publik).');
        }

        const awalanVideo = String((opsi && opsi.namaVideo) || '').trim();
        const awalanThumb = String((opsi && opsi.namaThumb) || '').trim();
        p.jumlahLangkah = daftarVideo.length + daftarGambar.length;
        p.berkasSelesai = 0;

        let no = 1;
        for (const f of daftarVideo) {
          p.tahap = 'mengunduh';
          const nama = awalanVideo
            ? `${awalanVideo}${daftarVideo.length > 1 ? ' ' + no : ''}${ekstensi(f.nama) || EKST_VIDEO_BAWAAN}`
            : namaAman(f.nama);
          await unduhSatu(p, f.id, dir, nama, 'video');
          no++;
        }
        no = 1;
        for (const f of daftarGambar) {
          p.tahap = 'mengunduh';
          const nama = awalanThumb
            ? `${awalanThumb}${daftarGambar.length > 1 ? ' ' + no : ''}${ekstensi(f.nama) || EKST_GAMBAR_BAWAAN}`
            : namaAman(f.nama);
          await unduhSatu(p, f.id, dir, nama, 'gambar');
          no++;
        }
      } else {
        // ── Mode berkas tunggal ──
        p.jumlahLangkah = (video ? 1 : 0) + (thumb ? 1 : 0);
        p.berkasSelesai = 0;
        if (video) {
          p.tahap = 'mengunduh';
          const nama = String((opsi && opsi.namaVideo) || '').trim() || 'video';
          await unduhSatu(p, video, dir, nama, 'video');
        }
        if (thumb) {
          p.tahap = 'mengunduh';
          const nama = String((opsi && opsi.namaThumb) || '').trim() || 'thumbnail';
          await unduhSatu(p, thumb, dir, nama, 'gambar');
        }
      }

      p.tahap = 'selesai';
      p.persen = 100;
      p.selesai = true;
      p.pesan = `Selesai — ${p.hasil.length} berkas masuk ke folder "${kanal}".`;
    } catch (e) {
      p.tahap = 'gagal';
      p.galat = e && e.message ? e.message : String(e);
      p.pesan = 'Gagal: ' + p.galat;
      p.selesai = true;
    }
  })();

  return { id: p.id, kanal };
}

module.exports = {
  akarAset, namaAman, namaKanalAman, jenisBerkas, folderKanal, folderKanalId,
  daftarAset, daftarBerkasKanal, jalurBerkas, hapusBerkas, hapusKanal,
  mulaiImpor, progres
};
