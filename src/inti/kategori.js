/**
 * Daftar kategori YouTube — SATU sumber kebenaran untuk backend & UI.
 *
 * Permintaan user (item 4): "tambahkan form untuk atur kategori".
 * Sebelumnya kategori SELALU '10' (Music) karena tidak ada form-nya sama
 * sekali — `opsi.kategoriId || '10'` di live.js tidak pernah menerima
 * nilai lain. Daftar ini dipakai UI untuk mengisi dropdown dan backend
 * untuk memvalidasi nilai yang masuk, jadi tidak ada lagi kategori
 * "ajaib" yang tidak dikenal YouTube.
 *
 * ID resmi dari YouTube Data API v3 (videoCategories.list, region ID).
 */

const KATEGORI = [
  { id: '1',  nama: 'Film & Animasi' },
  { id: '2',  nama: 'Mobil & Kendaraan' },
  { id: '10', nama: 'Musik' },
  { id: '15', nama: 'Hewan Peliharaan' },
  { id: '17', nama: 'Olahraga' },
  { id: '19', nama: 'Travel & Event' },
  { id: '20', nama: 'Gaming' },
  { id: '22', nama: 'Orang & Blog' },
  { id: '23', nama: 'Komedi' },
  { id: '24', nama: 'Hiburan' },
  { id: '25', nama: 'Berita & Politik' },
  { id: '26', nama: 'Cara & Gaya' },
  { id: '27', nama: 'Pendidikan' },
  { id: '28', nama: 'Sains & Teknologi' },
  { id: '29', nama: 'Nonprofit & Aktivisme' }
];

const BAWAAN = '10';

/** Nama kategori dari id — selalu mengembalikan sesuatu yang bisa ditampilkan. */
function namaKategori(id) {
  const k = KATEGORI.find(x => String(x.id) === String(id));
  return k ? k.nama : (id ? `Kategori ${id}` : 'Musik');
}

/** Validasi: kembalikan id yang sah, kalau tidak dikenal → bawaan. */
function kategoriSah(id) {
  const s = String(id == null ? '' : id).trim();
  return KATEGORI.some(x => x.id === s) ? s : BAWAAN;
}

/** Daftar id yang sah (untuk validasi cepat). */
function idSah(id) {
  return KATEGORI.some(x => x.id === String(id == null ? '' : id).trim());
}

// ═══════════════════════════════════════════════════════════════════════
//  KATEGORI LANGSUNG DARI YOUTUBE (dokumentasi: videoCategories/list)
//
//  Permintaan user (poin 3): "cek logika ytmads yang website dulu sukses".
//
//  Endpoint resmi:
//    GET https://www.googleapis.com/youtube/v3/videoCategories
//        ?part=snippet&regionCode=<ISO-3166-1 alpha-2>&hl=id
//
//  Kenapa ini penting: daftar kategori BERBEDA per negara, dan hanya
//  kategori yang dikembalikan endpoint inilah yang SAH dipakai di
//  `snippet.categoryId`. Kalau id yang tidak sah dikirim, YouTube menolak
//  dengan `invalidCategoryId (400)`.
//
//  Daftar statis di atas tetap dipertahankan sebagai CADANGAN kalau
//  jaringan/kuota sedang bermasalah — jadi UI tidak pernah kosong.
// ═══════════════════════════════════════════════════════════════════════

let simpananDinamis = { region: '', waktu: 0, daftar: [] };
const UMUR_SIMPANAN_MS = 12 * 60 * 60 * 1000;   // 12 jam

/**
 * Ambil daftar kategori resmi dari YouTube untuk satu region.
 *
 * @param {string} accessToken  token channel mana pun yang sudah login
 * @param {string} [region]     kode negara ISO (bawaan 'ID')
 * @returns {Promise<Array<{id:string,nama:string}>>}
 */
async function muatDariYouTube(accessToken, region = 'ID') {
  const reg = String(region || 'ID').toUpperCase().slice(0, 2);

  // Pakai simpanan kalau masih segar
  const kini = Date.now();
  if (simpananDinamis.region === reg &&
      simpananDinamis.daftar.length &&
      kini - simpananDinamis.waktu < UMUR_SIMPANAN_MS) {
    return simpananDinamis.daftar;
  }

  const url = 'https://www.googleapis.com/youtube/v3/videoCategories' +
    `?part=snippet&regionCode=${encodeURIComponent(reg)}&hl=id`;

  const r = await fetch(url, {
    headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' }
  });
  const teks = await r.text();
  let j = {};
  try { j = JSON.parse(teks); } catch (_) {}
  if (!r.ok) {
    const p = (j.error && j.error.message) || teks.slice(0, 200);
    throw new Error(`videoCategories.list gagal (HTTP ${r.status}): ${p}`);
  }

  // Hanya kategori yang BOLEH dipakai untuk video (assignable === true)
  const daftar = (j.items || [])
    .filter(it => it && it.snippet && it.snippet.assignable !== false)
    .map(it => ({ id: String(it.id), nama: it.snippet.title || ('Kategori ' + it.id) }))
    .sort((a, b) => a.nama.localeCompare(b.nama, 'id'));

  if (!daftar.length) throw new Error('YouTube tidak mengembalikan kategori untuk region ' + reg);

  simpananDinamis = { region: reg, waktu: kini, daftar };
  return daftar;
}

/** Kembalikan simpanan dinamis kalau ada (tanpa memanggil jaringan). */
function dariSimpanan() {
  return simpananDinamis.daftar.length ? simpananDinamis : null;
}

/** Bersihkan simpanan (dipakai uji / tombol "muat ulang"). */
function lupakanSimpanan() {
  simpananDinamis = { region: '', waktu: 0, daftar: [] };
}

module.exports = {
  KATEGORI, BAWAAN, namaKategori, kategoriSah, idSah,
  muatDariYouTube, dariSimpanan, lupakanSimpanan
};
