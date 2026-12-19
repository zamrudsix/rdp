// ═══════════════════════════════════════════════════════════
//  YTmads Studio — SPINTAX
//
//  Permintaan user: "support spintax untuk judul, deskripsi, tags untuk
//  di live streaming dan add item".
//
//  Sintaks:
//    {pagi|siang|malam}          → pilih satu acak
//    {a|{b|c}}                   → bersarang (didukung)
//    \{bukan spintax\}           → kurung kurawal literal
//    {{baris1\nbaris2|baris2}}   → boleh memuat baris baru (\n)
//
//  Kenapa dibuat modul sendiri:
//    • Parser lama (regex sekali jalan) tidak bisa bersarang dan tidak
//      menghormati escape, sehingga judul seperti "Lofi {1|2} jam \{ASMR\}"
//      keluar salah.
//    • Perlu fungsi hitung kombinasi & contoh hasil untuk ditampilkan di UI
//      supaya user tahu spintax-nya terbaca.
//    • Harus dipakai bersama oleh live.js, queue.js, dan rute API.
// ═══════════════════════════════════════════════════════════
'use strict';

const MAKS_KEDALAMAN = 12; // penjaga agar input aneh tidak bikin loop tak berujung

/**
 * Cari isi blok `{...}` mulai dari posisi `awal`, memperhatikan bersarang.
 * @returns {{isi:string, akhir:number}|null} null bila kurung tidak seimbang
 */
function cariBlok(teks, awal) {
  let dalam = 0;
  for (let i = awal; i < teks.length; i++) {
    const c = teks[i];
    if (c === '\\') { i++; continue; }        // lewati karakter yang di-escape
    if (c === '{') dalam++;
    else if (c === '}') {
      dalam--;
      if (dalam === 0) return { isi: teks.slice(awal + 1, i), akhir: i };
    }
  }
  return null;
}

/**
 * Pisahkan isi blok pada tanda `|` tingkat atas (abaikan `|` di dalam blok
 * bersarang dan yang di-escape).
 */
function pisahPilihan(isi) {
  const hasil = [];
  let buf = '';
  let dalam = 0;
  for (let i = 0; i < isi.length; i++) {
    const c = isi[i];
    if (c === '\\') { buf += c; if (i + 1 < isi.length) buf += isi[++i]; continue; }
    if (c === '{') dalam++;
    else if (c === '}') dalam--;
    if (c === '|' && dalam === 0) { hasil.push(buf); buf = ''; continue; }
    buf += c;
  }
  hasil.push(buf);
  return hasil;
}

/**
 * Susun spintax: pilih satu opsi acak untuk setiap blok.
 * @param {string} teks
 * @param {() => number} [acak] fungsi angka 0..1 (bisa diganti saat uji)
 * @returns {string}
 */
function susun(teks, acak) {
  if (teks == null) return '';
  let s = String(teks);
  if (!s.includes('{')) return bukaEscape(s);
  const rnd = typeof acak === 'function' ? acak : Math.random;

  let penjaga = 0;
  while (s.includes('{') && penjaga++ < MAKS_KEDALAMAN * 40) {
    let berubah = false;
    let keluar = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') { keluar += c; if (i + 1 < s.length) keluar += s[++i]; continue; }
      if (c === '{') {
        const blok = cariBlok(s, i);
        if (blok && pisahPilihan(blok.isi).length > 1) {
          const pilihan = pisahPilihan(blok.isi);
          const ambil = pilihan[Math.floor(rnd() * pilihan.length)] || '';
          keluar += ambil;
          i = blok.akhir;
          berubah = true;
          continue;
        }
        // blok tanpa `|` → buang kurungnya, isi tetap
        if (blok) {
          keluar += pisahPilihan(blok.isi)[0];
          i = blok.akhir;
          berubah = true;
          continue;
        }
      }
      keluar += c;
    }
    s = keluar;
    if (!berubah) break;
  }
  return bukaEscape(s);
}

/** Ubah `\{` `\}` `\|` menjadi karakter aslinya di hasil akhir. */
function bukaEscape(teks) {
  return String(teks).replace(/\\([{}|\\])/g, '$1').replace(/\\n/g, '\n');
}

/** Apakah teks memuat spintax yang benar-benar bisa dipilih. */
function adaSpintax(teks) {
  const s = String(teks || '');
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '{') {
      const blok = cariBlok(s, i);
      if (blok && pisahPilihan(blok.isi).length > 1) return true;
      if (blok) i = blok.akhir;
    }
  }
  return false;
}

/** Banyak kombinasi unik yang mungkin (untuk info di UI). */
function jumlahKombinasi(teks) {
  const s = String(teks || '');
  let total = 1;
  let faktor = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '{') {
      const blok = cariBlok(s, i);
      if (blok) {
        const pilihan = pisahPilihan(blok.isi);
        const n = Math.max(1, pilihan.length);
        total *= n;
        if (n > 1) faktor++;
        i = blok.akhir;
      }
    }
  }
  return { kombinasi: total, blok: faktor };
}

/** Beberapa contoh hasil (untuk pratinjau di UI, maksimal `n` unik). */
function contoh(teks, n = 3) {
  const keluar = [];
  const terlihat = new Set();
  for (let i = 0; i < n * 6 && keluar.length < n; i++) {
    const h = susun(teks);
    if (terlihat.has(h)) continue;
    terlihat.add(h);
    keluar.push(h);
  }
  return keluar.length ? keluar : [String(teks || '')];
}

/**
 * Periksa keseimbangan kurung kurawal.
 * @returns {{valid:boolean, pesan:string}}
 */
function periksa(teks) {
  const s = String(teks || '');
  let dalam = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '{') dalam++;
    else if (s[i] === '}') {
      dalam--;
      if (dalam < 0) return { valid: false, pesan: 'Ada "}" tanpa "{" pembuka' };
    }
  }
  if (dalam > 0) return { valid: false, pesan: `Ada ${dalam} "{" yang belum ditutup` };
  return { valid: true, pesan: '' };
}

/** Ringkasan lengkap untuk satu kolom (judul/deskripsi/tags). */
function info(teks) {
  const s = String(teks || '');
  const cek = periksa(s);
  const j = jumlahKombinasi(s);
  return {
    ada: adaSpintax(s),
    valid: cek.valid,
    pesan: cek.pesan,
    kombinasi: j.kombinasi,
    blok: j.blok,
    contoh: adaSpintax(s) ? contoh(s, 3) : [s]
  };
}

module.exports = { susun, adaSpintax, jumlahKombinasi, contoh, periksa, info };
