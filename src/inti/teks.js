// ═══════════════════════════════════════════════════════════
//  YTmads Studio — PERAPI TEKS (deskripsi, judul, tag)
//
//  Permintaan user:
//    (poin 5) "untuk sistem spintax deskripsi support html tab
//              enter yang rapi kan ?"
//    (poin 4) tag yang diisi di app tidak masuk ke live
//
//  MASALAH yang diselesaikan modul ini:
//    • YouTube HANYA merender baris baru (\n). HTML TIDAK dirender —
//      jadi "<br>" yang diketik user muncul sebagai teks literal.
//    • Deskripsi dari Windows memakai \r\n → di YouTube jadi baris
//      ganda (baris kosong di antara setiap baris).
//    • Karakter tab bikin indentasi aneh / dipotong YouTube.
//    • Tag dengan karakter  < > { } \ / [ ]  DITOLAK YouTube, dan
//      sisa spintax yang tidak sengaja tertinggal (mis. "{a|b}")
//      membuat SELURUH daftar tag ditolak secara diam-diam.
//    • Tag > 50 karakter per tag / > 500 karakter total ditolak.
//
//  Modul ini murni (tanpa efek samping) supaya mudah diuji.
// ═══════════════════════════════════════════════════════════
'use strict';

// ── Entitas HTML → karakter asli ──────────────────────────────────────
const ENTITAS = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', laquo: '«', raquo: '»',
  bull: '•', middot: '·', deg: '°', euro: '€', pound: '£',
  copy: '©', reg: '®', trade: '™', times: '×', divide: '÷'
};

/**
 * Ubah entitas HTML menjadi karakter aslinya.
 * Mendukung bentuk bernama (&amp;), desimal (&#38;), dan heksadesimal (&#x26;).
 */
function bukaEntitas(teks) {
  return String(teks == null ? '' : teks)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const n = parseInt(h, 16);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(Math.min(n, 0x10ffff)) : '';
    })
    .replace(/&#(\d+);/g, (_, d) => {
      const n = parseInt(d, 10);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(Math.min(n, 0x10ffff)) : '';
    })
    .replace(/&([a-z]+);/gi, (m, nama) => {
      const k = String(nama).toLowerCase();
      return Object.prototype.hasOwnProperty.call(ENTITAS, k) ? ENTITAS[k] : m;
    });
}

/**
 * Ubah HTML sederhana menjadi teks biasa yang RAPI untuk deskripsi YouTube.
 * Tag pemformatan (b/i/strong/em/u/s/span/font) dibuang tapi isinya tetap.
 * Tag pemisah baris (br/p/div/li/tr/h1-h6) menjadi baris baru.
 */
function htmlKeTeks(teks) {
  let s = String(teks == null ? '' : teks);

  // <script>/<style> beserta isinya dibuang total
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');

  // Tautan → "teks (url)"
  s = s.replace(/<a\b[^>]*href\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a\s*>/gi,
    (_, url, isi) => {
      const t = String(isi).replace(/<[^>]*>/g, '').trim();
      const u = String(url).trim();
      if (!t) return u;
      if (!u || t === u) return t;
      return `${t} (${u})`;
    });

  // Daftar: <li> jadi "• "
  s = s.replace(/<li\b[^>]*>/gi, '\n• ');

  // Judul → baris sendiri
  s = s.replace(/<\/h[1-6]\s*>/gi, '\n');
  s = s.replace(/<h[1-6]\b[^>]*>/gi, '\n');

  // Pemisah baris
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<hr\s*\/?>/gi, '\n────────────────\n');
  s = s.replace(/<\/(p|div|li|tr|ul|ol|table|blockquote|section|article)\s*>/gi, '\n');
  s = s.replace(/<(p|div|tr|ul|ol|table|blockquote|section|article)\b[^>]*>/gi, '\n');

  // Tag yang tersisa dibuang (pemformatan dipertahankan isinya)
  s = s.replace(/<[^>]*>/g, '');

  return bukaEntitas(s);
}

/**
 * Rapikan deskripsi supaya tampil rapi di YouTube.
 *
 * Urutan penting: HTML dikonversi lebih dulu, baru newline dinormalisasi,
 * supaya "<br>\r\n" tidak menghasilkan tiga baris kosong.
 *
 * @param {string} teks
 * @param {{maksBarisKosong?:number, maksPanjang?:number, simpanHtml?:boolean}} [opsi]
 * @returns {string}
 */
function rapikanDeskripsi(teks, opsi = {}) {
  const maksBarisKosong = opsi.maksBarisKosong == null ? 1 : opsi.maksBarisKosong;
  const maksPanjang = opsi.maksPanjang == null ? 5000 : opsi.maksPanjang;

  // 1) HTML → teks (kecuali user memang ingin HTML dipertahankan)
  let s = opsi.simpanHtml ? bukaEntitas(String(teks == null ? '' : teks)) : htmlKeTeks(teks);

  // 2) Semua bentuk baris baru → \n
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/\u2028|\u2029/g, '\n');   // pemisah baris unicode
  s = s.replace(/\u00a0/g, ' ');           // non-breaking space

  // 3) Tab → satu spasi (tab bikin indentasi aneh di YouTube)
  s = s.replace(/\t/g, ' ');

  // 4) Buang spasi/tab di ujung setiap baris
  s = s.replace(/[ \t]+$/gm, '');
  s = s.replace(/^[ \t]+/gm, '');

  // 5) Rapatkan spasi ganda (tapi JANGAN sentuh baris baru)
  s = s.replace(/[ ]{2,}/g, ' ');

  // 6) Batasi jumlah baris kosong berturut-turut
  const batas = '\n'.repeat(maksBarisKosong + 1);
  const pola = new RegExp('\\n{' + (maksBarisKosong + 2) + ',}', 'g');
  s = s.replace(pola, batas);

  // 7) Buang baris kosong di awal & akhir
  s = s.replace(/^\n+/, '').replace(/\n+$/, '');

  if (s.length > maksPanjang) s = s.slice(0, maksPanjang);

  return s;
}

/**
 * Rapikan judul: YouTube tidak merender baris baru di judul, jadi semua
 * baris baru/tab diubah menjadi satu spasi.
 */
function rapikanJudul(teks, maksPanjang = 100) {
  let s = htmlKeTeks(teks);
  s = s.replace(/[\r\n\t]+/g, ' ');
  s = s.replace(/\s{2,}/g, ' ').trim();
  if (s.length > maksPanjang) s = s.slice(0, maksPanjang).trim();
  return s;
}

// Karakter yang DITOLAK YouTube di dalam tag
const TAG_TERLARANG = /[<>{}[\]\\/|*"'`#%&+=~^;:!?@$()]/g;

/**
 * Bersihkan SATU tag.
 * Karakter terlarang dibuang, spasi dirapikan, dipotong 50 karakter.
 */
function rapikanTag(teks) {
  let s = htmlKeTeks(teks);
  s = s.replace(/[\r\n\t]+/g, ' ');
  s = s.replace(TAG_TERLARANG, ' ');
  s = s.replace(/\s{2,}/g, ' ').trim();
  if (s.length > 50) s = s.slice(0, 50).trim();
  return s;
}

/**
 * Bersihkan DAFTAR tag sesuai aturan YouTube:
 *   • maksimum 50 karakter per tag
 *   • total maksimum 500 karakter (termasuk pemisah koma)
 *   • tag kosong / duplikat dibuang
 *   • maksimum 30 tag
 *
 * @param {string[]|string} daftar
 * @returns {string[]}
 */
function validasiTag(daftar) {
  const arr = Array.isArray(daftar) ? daftar : String(daftar || '').split(',');
  const keluar = [];
  const terlihat = new Set();
  let total = 0;

  for (const mentah of arr) {
    if (keluar.length >= 30) break;
    const t = rapikanTag(mentah);
    if (!t) continue;
    const kunci = t.toLowerCase();
    if (terlihat.has(kunci)) continue;
    // total = panjang gabungan + koma pemisah antar tag
    const tambah = t.length + (keluar.length ? 1 : 0);
    if (total + tambah > 500) break;
    terlihat.add(kunci);
    keluar.push(t);
    total += tambah;
  }
  return keluar;
}

/**
 * Ringkas masalah teks untuk ditampilkan di UI/log.
 * @returns {{teks:string, diubah:boolean, catatan:string[]}}
 */
function periksaTeks(mentah, jenis = 'deskripsi') {
  const asli = String(mentah == null ? '' : mentah);
  const catatan = [];

  if (/<(br|p|div|li|h[1-6]|b|i|u|strong|em|a)\b/i.test(asli)) catatan.push('HTML diubah ke teks biasa');
  if (/\r\n?/.test(asli)) catatan.push('baris baru Windows dirapikan');
  if (/\t/.test(asli)) catatan.push('tab diubah ke spasi');
  if (/&[a-z]+;|&#\d+;/i.test(asli)) catatan.push('entitas HTML dibuka');

  let hasil;
  if (jenis === 'judul') hasil = rapikanJudul(asli);
  else if (jenis === 'tag') hasil = rapikanTag(asli);
  else hasil = rapikanDeskripsi(asli);

  if (asli.length > 5000 && jenis === 'deskripsi') catatan.push('dipotong ke 5000 karakter (batas YouTube)');

  return { teks: hasil, diubah: hasil !== asli, catatan };
}

module.exports = {
  bukaEntitas,
  htmlKeTeks,
  rapikanDeskripsi,
  rapikanJudul,
  rapikanTag,
  validasiTag,
  periksaTeks
};
