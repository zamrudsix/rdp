// ═══════════════════════════════════════════════════════════
//  YTmads Studio — AUTO SUBTITLE (poin 5)
//
//  Permintaan user: "tambahkan fitur auto subtitle live khusus untuk judul
//  dan deskripsi".
//
//  Artinya: aplikasi membuat sendiri berkas subtitle (.srt) yang isinya
//  HANYA judul + deskripsi siaran (bukan transkrip audio), lalu memasangnya
//  sebagai caption/track subtitle pada video YouTube hasil siaran itu.
//
//  Alur:
//    1. Saat siaran dimulai, SRT disusun dari judul & deskripsi yang
//       BENAR-BENAR dipakai (setelah spintax) dan disimpan di folder
//       aplikasi: <portable>/subtitle/  → selalu bisa dibuka/dicek user.
//    2. Saat siaran selesai/dihentikan, SRT itu diunggah ke video lewat
//       YouTube Data API `captions.insert`.
//
//  Catatan penting (kenapa diunggah SETELAH siaran berakhir):
//    YouTube hanya menerima caption untuk video yang sudah diproses.
//    Selama broadcast masih berstatus live/upcoming, `captions.insert`
//    ditolak. Karena itu pemasangan dilakukan setelah broadcast menjadi
//    VOD (status complete) — sama seperti pemasangan tag.
//
//  Gagal memasang TIDAK boleh menggagalkan siaran: semua galat hanya
//  dicatat ke log dengan alasannya.
//
//  ── YANG MEMBUAT MODUL INI "MATANG" ──────────────────────────────────
//   1. Teks dibersihkan dulu: entitas HTML (&amp; &quot; &#39; &nbsp;)
//      diterjemahkan, tag HTML dibuang, sisa spintax {a|b} dibuang, tab
//      dan spasi ganda dirapikan, karakter kendali dibuang.
//   2. Baris dibungkus mengikuti aturan subtitle pada umumnya:
//      maksimal 42 karakter per baris, maksimal 2 baris per cue, pemotongan
//      selalu di batas KATA (tidak memotong kata di tengah).
//   3. Durasi tiap cue minimal 1,2 detik dan tidak pernah bertumpuk.
//   4. Kalau durasi video diketahui, seluruh cue WAJIB muat di dalamnya —
//      jarak antar-cue diperkecil otomatis supaya tidak ada cue yang
//      berada di luar akhir video (caption di luar durasi akan ditolak).
//   5. SRT diperiksa ulang (dibaca kembali) sebelum ditulis/disimpan, jadi
//      berkas yang ditulis ke folder aplikasi dijamin berbentuk benar.
//   6. Saat mengunggah, video hasil siaran sering MASIH DIPROSES YouTube.
//      Karena itu ada percobaan ulang bertahap (10s, 20s, 30s, …) khusus
//      untuk galat "video belum siap", bukan untuk galat izin.
//   7. Track tidak pernah menumpuk: kalau bahasa yang sama sudah punya
//      caption, yang lama DIPERBARUI (captions.update), bukan ditambah
//      menjadi track kedua.
// ═══════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');

let akarSubtitle = '';

// Batas yang dipakai industri subtitle (dan aman untuk pemutar YouTube).
const MAKS_KARAKTER_BARIS = 42;
const MAKS_BARIS_PER_CUE = 2;
// Batas KERAS: dipakai hanya untuk kata tunggal yang tidak bisa dipisah
// (mis. tautan panjang tanpa spasi). Tautan yang dipotong di tengah justru
// tidak berguna, jadi dibiarkan utuh asal tidak melewati batas ini.
const MAKS_KARAKTER_KERAS = 80;
const DURASI_MIN_CUE = 1.2;      // detik — di bawah ini caption "berkedip"
const DURASI_MAKS_CUE = 8;       // detik — di atas ini caption terasa menggantung

function setAkar(akar) {
  akarSubtitle = path.join(akar, 'subtitle');
  try { if (!fs.existsSync(akarSubtitle)) fs.mkdirSync(akarSubtitle, { recursive: true }); } catch (_) {}
  return akarSubtitle;
}

function getAkar() { return akarSubtitle; }

// ── Pembersih teks ────────────────────────────────────────────────────
const ENTITAS = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
  '&apos;': "'", '&nbsp;': ' ', '&mdash;': '—', '&ndash;': '–',
  '&hellip;': '…', '&laquo;': '«', '&raquo;': '»', '&rsquo;': '’', '&lsquo;': '‘'
};

function bersihkanTeks(teks) {
  let t = String(teks == null ? '' : teks);
  // <br> / </p> / </div> → baris baru supaya struktur deskripsi tetap terjaga
  t = t.replace(/<br\s*\/?>/gi, '\n')
       .replace(/<\/(p|div|li|h[1-6])\s*>/gi, '\n')
       .replace(/<[^>]*>/g, '');
  // entitas HTML (yang dikenal, lalu yang berbentuk numerik)
  t = t.replace(/&[a-z#0-9]+;/gi, (m) => {
    const k = m.toLowerCase();
    if (ENTITAS[k] !== undefined) return ENTITAS[k];
    const num = /^&#(\d+);$/.exec(k);
    if (num) { try { return String.fromCodePoint(Number(num[1])); } catch (_) { return ''; } }
    const hex = /^&#x([0-9a-f]+);$/.exec(k);
    if (hex) { try { return String.fromCodePoint(parseInt(hex[1], 16)); } catch (_) { return ''; } }
    return m;
  });
  // sisa spintax yang belum terpilih (jaring pengaman — normalnya sudah
  // dirapikan modul spintax sebelum sampai ke sini)
  t = t.replace(/\{[^{}]*\|[^{}]*\}/g, (m) => m.split('|')[0].replace(/^\{|\}$/g, ''));
  // karakter kendali (kecuali newline & tab)
  t = t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  // tab → spasi, spasi ganda → satu
  t = t.replace(/\t/g, ' ').replace(/[ ]{2,}/g, ' ');
  return t;
}

/**
 * Pecah satu blok teks menjadi baris-baris cue, dengan pembungkusan kata.
 * @returns {string[]} daftar baris cue (tiap elemen = isi satu cue, boleh
 *                     mengandung "\n" kalau terpaksa 2 baris)
 */
function bungkusBaris(teks, maksKarakter = MAKS_KARAKTER_BARIS, maksBaris = MAKS_BARIS_PER_CUE) {
  const keluar = [];
  const paragraf = String(teks || '').split('\n').map(s => s.trim()).filter(Boolean);

  for (const p of paragraf) {
    const kata = p.split(' ').filter(Boolean);
    let baris = [];                       // baris-baris di dalam cue sekarang

    const tutupCue = () => {
      if (baris.length) { keluar.push(baris.join('\n')); baris = []; }
    };
    const taruh = (kataBaru) => {
      if (!baris.length) { baris.push(kataBaru); return; }
      const akhir = baris.length - 1;
      // 1) masih muat di baris terakhir → lanjutkan baris itu
      if ((baris[akhir] + ' ' + kataBaru).length <= maksKarakter) { baris[akhir] += ' ' + kataBaru; return; }
      // 2) belum mencapai batas baris per cue → buka baris baru di cue yang SAMA
      if (baris.length < maksBaris) { baris.push(kataBaru); return; }
      // 3) cue sudah penuh → cue baru
      tutupCue();
      baris.push(kataBaru);
    };

    for (const w of kata) {
      let sisa = w;
      // Kata tunggal yang lebih panjang dari batas KERAS dipecah paksa —
      // ini satu-satunya keadaan di mana kata boleh terpotong (mis. tautan
      // sangat panjang tanpa spasi), karena kalau tidak, barisnya pasti
      // jauh melebihi batas dan tampilannya rusak.
      while (sisa.length > MAKS_KARAKTER_KERAS) {
        if (baris.length) tutupCue();
        baris.push(sisa.slice(0, MAKS_KARAKTER_KERAS));
        sisa = sisa.slice(MAKS_KARAKTER_KERAS);
        tutupCue();
      }
      if (sisa) taruh(sisa);
    }
    tutupCue();
  }
  return keluar;
}

// ── Stempel waktu SRT ────────────────────────────────────────────────
function stempel(detik) {
  const d = Math.max(0, Number(detik) || 0);
  const jam = String(Math.floor(d / 3600)).padStart(2, '0');
  const mnt = String(Math.floor((d % 3600) / 60)).padStart(2, '0');
  const dtk = String(Math.floor(d % 60)).padStart(2, '0');
  const ms = String(Math.round((d - Math.floor(d)) * 1000)).padStart(3, '0').slice(0, 3);
  return `${jam}:${mnt}:${dtk},${ms}`;
}

/**
 * Susun isi berkas .srt dari judul + deskripsi.
 *
 * @param {string} judul      judul siaran (yang benar-benar dipakai)
 * @param {string} deskripsi  deskripsi siaran
 * @param {object} opsi
 *   detikPerCue  jarak antar cue (default 5 detik)
 *   maksCue      jumlah cue maksimal (default 120)
 *   durasiVideo  kalau diketahui (detik) → cue dipastikan tidak melewatinya
 *   mulaiDetik   kapan cue pertama muncul (default 0,5 detik)
 *   tanpaJudul   true = judul tidak dijadikan cue pertama
 * @returns {string} isi .srt ('' kalau tidak ada teks)
 */
function susunSRT(judul, deskripsi, opsi = {}) {
  const maksCue = Math.max(1, Number(opsi.maksCue) || 120);
  const mulaiDetik = Number.isFinite(Number(opsi.mulaiDetik)) ? Math.max(0, Number(opsi.mulaiDetik)) : 0.5;
  const durasiVideo = Number(opsi.durasiVideo) > 0 ? Number(opsi.durasiVideo) : 0;

  const blok = [];
  const judulBersih = bersihkanTeks(judul).trim();
  if (judulBersih && !opsi.tanpaJudul) blok.push(judulBersih);
  const deskBersih = bersihkanTeks(deskripsi).trim();
  if (deskBersih) blok.push(deskBersih);

  const cueTeks = [];
  for (const b of blok) for (const c of bungkusBaris(b)) cueTeks.push(c);
  const potong = cueTeks.slice(0, maksCue);
  if (!potong.length) return '';

  // ── Hitung jarak antar cue ────────────────────────────────────────
  let detikPerCue = Math.max(DURASI_MIN_CUE, Number(opsi.detikPerCue) || 5);
  if (detikPerCue > DURASI_MAKS_CUE) detikPerCue = DURASI_MAKS_CUE;

  // Kalau durasi video diketahui: seluruh cue harus selesai sebelum video
  // berakhir. Kalau tidak cukup, jarak diperkecil (bukan cue yang dibuang).
  if (durasiVideo > 0) {
    const tersedia = Math.max(1, durasiVideo - mulaiDetik);
    const perlu = detikPerCue * potong.length;
    if (perlu > tersedia) {
      detikPerCue = Math.max(DURASI_MIN_CUE, tersedia / potong.length);
      // Kalau setelah diperkecil pun masih tidak muat (video sangat pendek),
      // kurangi jumlah cue supaya tidak ada cue di luar durasi video.
      const muat = Math.max(1, Math.floor(tersedia / detikPerCue));
      if (muat < potong.length) potong.length = muat;
    }
  }

  const baris = [];
  let waktu = mulaiDetik;
  potong.forEach((teksCue, i) => {
    const mulai = waktu;
    let selesai = mulai + detikPerCue;
    if (selesai - mulai < DURASI_MIN_CUE) selesai = mulai + DURASI_MIN_CUE;
    if (durasiVideo > 0 && selesai > durasiVideo) selesai = durasiVideo;
    if (selesai <= mulai) selesai = mulai + DURASI_MIN_CUE;
    baris.push(`${i + 1}\n${stempel(mulai)} --> ${stempel(selesai)}\n${teksCue}\n`);
    waktu = selesai;
  });

  return baris.join('\n');
}

/**
 * Baca kembali SRT yang sudah disusun dan pastikan bentuknya benar.
 * Dipakai sebagai pengaman sebelum berkas ditulis / dikirim ke YouTube.
 * @returns {{valid:boolean, jumlahCue:number, galat:string[], maksKarakterBaris:number, durasiAkhir:number}}
 */
function periksaSRT(srt) {
  const galat = [];
  const teks = String(srt || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  if (!teks) return { valid: false, jumlahCue: 0, galat: ['berkas kosong'], maksKarakterBaris: 0, durasiAkhir: 0 };

  const blok = teks.split(/\n{2,}/).map(b => b.trim()).filter(Boolean);
  let sebelumnya = -1;
  let maksKarakterBaris = 0;
  let durasiAkhir = 0;
  let barisTerlaluPanjang = 0;   // baris >42 karakter YANG SEHARUSNYA bisa dibungkus
  let barisTautan = 0;           // baris >42 karakter karena satu kata utuh (tautan)

  blok.forEach((b, i) => {
    const lines = b.split('\n');
    if (lines.length < 2) { galat.push(`cue ${i + 1}: struktur kurang dari 2 baris`); return; }
    if (String(lines[0]).trim() !== String(i + 1)) galat.push(`cue ${i + 1}: nomor urut tidak berurutan ("${lines[0]}")`);
    const m = /^(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})$/.exec(String(lines[1]).trim());
    if (!m) { galat.push(`cue ${i + 1}: stempel waktu tidak berbentuk SRT ("${lines[1]}")`); return; }
    const keDetik = (h, mn, s, ms) => Number(h) * 3600 + Number(mn) * 60 + Number(s) + Number(ms) / 1000;
    const a = keDetik(m[1], m[2], m[3], m[4]);
    const z = keDetik(m[5], m[6], m[7], m[8]);
    if (z <= a) galat.push(`cue ${i + 1}: waktu selesai tidak setelah waktu mulai`);
    if (a < sebelumnya - 0.001) galat.push(`cue ${i + 1}: waktu bertumpuk dengan cue sebelumnya`);
    sebelumnya = z;
    durasiAkhir = Math.max(durasiAkhir, z);
    const isiCue = lines.slice(2);
    if (isiCue.length > MAKS_BARIS_PER_CUE) galat.push(`cue ${i + 1}: lebih dari ${MAKS_BARIS_PER_CUE} baris`);
    for (const l of isiCue) {
      maksKarakterBaris = Math.max(maksKarakterBaris, l.length);
      if (l.length > MAKS_KARAKTER_BARIS) {
        // Baris panjang wajar HANYA kalau isinya satu kata utuh (tautan).
        if (/\s/.test(l.trim())) { barisTerlaluPanjang++; galat.push(`cue ${i + 1}: baris ${l.length} karakter dan masih bisa dibungkus`); }
        else barisTautan++;
      }
    }
  });

  return {
    valid: galat.length === 0,
    jumlahCue: blok.length,
    galat,
    maksKarakterBaris,
    barisTautan,
    barisTerlaluPanjang,
    durasiAkhir: Math.round(durasiAkhir * 1000) / 1000
  };
}

// ── Simpan SRT ke folder aplikasi ─────────────────────────────────────
/**
 * Ubah template per-negara (bendera + nama + blok kode) menjadi teks
 * subtitle. Blok di dalam ``` diambil; kalau tidak ada, seluruh teks dipakai.
 */
// Kode bahasa YouTube untuk template negara.
// Nama/flag tidak wajib persis sama; parser juga menerima "### Russia".
const BAHASA_NEGARA = new Map([
  ['usa', 'en'], ['united states', 'en'], ['uk', 'en-GB'], ['united kingdom', 'en-GB'],
  ['canada', 'en-CA'], ['australia', 'en-AU'], ['new zealand', 'en-NZ'], ['ireland', 'en-IE'],
  ['india', 'en'], ['singapore', 'en'], ['philippines', 'en'], ['south africa', 'en'],
  ['russia', 'ru'], ['россия', 'ru'],
  ['germany', 'de'], ['deutschland', 'de'], ['france', 'fr'], ['spain', 'es'],
  ['italy', 'it'], ['portugal', 'pt'], ['brazil', 'pt-BR'], ['mexico', 'es'],
  ['netherlands', 'nl'], ['belgium', 'nl'], ['poland', 'pl'], ['ukraine', 'uk'],
  ['turkey', 'tr'], ['türkiye', 'tr'], ['japan', 'ja'], ['south korea', 'ko'],
  ['korea', 'ko'], ['china', 'zh-CN'], ['taiwan', 'zh-TW'],
  ['vietnam', 'vi'], ['thailand', 'th'], ['indonesia', 'id'],
  ['malaysia', 'ms'], ['arabic', 'ar'], ['saudi arabia', 'ar'],
  ['egypt', 'ar'], ['uae', 'ar'], ['hindi', 'hi'], ['filipino', 'fil'], ['tagalog', 'fil'],
  ['switzerland', 'de'], ['swiss', 'de'],
  ['sweden', 'sv'], ['norway', 'no'], ['denmark', 'da'], ['finland', 'fi'],
  ['czech republic', 'cs'], ['czechia', 'cs'], ['czech', 'cs'], ['greece', 'el'],
  ['romania', 'ro'], ['hungary', 'hu'], ['israel', 'he'],
  ['afrikaans', 'af'], ['amharic', 'am'], ['azerbaijani', 'az'], ['belarusian', 'be'],
  ['bulgarian', 'bg'], ['bengali', 'bn'], ['bosnian', 'bs'], ['catalan', 'ca'],
  ['estonian', 'et'], ['basque', 'eu'], ['persian', 'fa'], ['farsi', 'fa'],
  ['galician', 'gl'], ['gujarati', 'gu'], ['hebrew', 'he'], ['croatian', 'hr'],
  ['armenian', 'hy'], ['icelandic', 'is'], ['georgian', 'ka'], ['kazakh', 'kk'],
  ['khmer', 'km'], ['kannada', 'kn'], ['kyrgyz', 'ky'], ['lao', 'lo'],
  ['lithuanian', 'lt'], ['latvian', 'lv'], ['macedonian', 'mk'], ['malayalam', 'ml'],
  ['mongolian', 'mn'], ['marathi', 'mr'], ['burmese', 'my'], ['myanmar', 'my'],
  ['nepali', 'ne'], ['punjabi', 'pa'], ['serbian', 'sr'], ['sinhala', 'si'],
  ['slovak', 'sk'], ['slovenian', 'sl'], ['albanian', 'sq'], ['swahili', 'sw'],
  ['tamil', 'ta'], ['telugu', 'te'], ['urdu', 'ur'], ['uzbek', 'uz'],
  ['zulu', 'zu'], ['welsh', 'cy'], ['irish', 'ga'],
  ['mexican spanish', 'es-MX'], ['latin america', 'es-419'],
  ['canadian french', 'fr-CA'], ['hong kong', 'zh-TW']
]);

const FLAG_BAHASA = new Map([
  ['🇷🇺', 'ru'], ['🇺🇸', 'en'], ['🇬🇧', 'en-GB'], ['🇨🇦', 'en-CA'], ['🇦🇺', 'en-AU'],
  ['🇳🇿', 'en-NZ'], ['🇮🇪', 'en-IE'], ['🇮🇳', 'en'], ['🇸🇬', 'en'], ['🇵🇭', 'en'],
  ['🇿🇦', 'en'], ['🇩🇪', 'de'], ['🇫🇷', 'fr'], ['🇪🇸', 'es'], ['🇮🇹', 'it'],
  ['🇵🇹', 'pt'], ['🇧🇷', 'pt-BR'], ['🇲🇽', 'es'], ['🇯🇵', 'ja'], ['🇰🇷', 'ko'],
  ['🇨🇳', 'zh-CN'], ['🇹🇼', 'zh-TW'], ['🇮🇩', 'id'], ['🇲🇾', 'ms'],
  ['🇻🇳', 'vi'], ['🇹🇭', 'th'], ['🇹🇷', 'tr'], ['🇺🇦', 'uk'], ['🇵🇱', 'pl'],
  ['🇳🇱', 'nl'], ['🇸🇪', 'sv'], ['🇳🇴', 'no'], ['🇩🇰', 'da'], ['🇫🇮', 'fi'],
  ['🇸🇦', 'ar'], ['🇪🇬', 'ar'], ['🇦🇪', 'ar'], ['🇨🇭', 'de'],
  ['🇮🇳', 'hi'], ['🇭🇰', 'zh-TW']
]);

function bahasaDariHeader(header) {
  const h = String(header || '').replace(/^\s*#+\s*/, '').trim();
  const flag = [...FLAG_BAHASA.keys()].find(f => h.startsWith(f));
  if (flag) return FLAG_BAHASA.get(flag);
  const nama = h.replace(/^[\u{1F1E6}-\u{1F1FF}]{2}\s*/u, '').trim().toLowerCase();
  if (BAHASA_NEGARA.has(nama)) return BAHASA_NEGARA.get(nama);
  return 'id';
}

function namaDariHeader(header) {
  return String(header || '').replace(/^\s*#+\s*/, '').trim()
    .replace(/^[\u{1F1E6}-\u{1F1FF}]{2}\s*/u, '').trim();
}

/**
 * Parse template:
 *   ### 🇷🇺 Russia
 *   ```
 *   {A|B} {C|D}
 *   ```
 *
 * Setiap negara menjadi satu track bahasa. Isi fenced code dipisahkan dari
 * header agar "Russia" tidak ikut tampil sebagai caption. Jika tidak ada
 * header negara, dibuat satu track bahasa Indonesia sebagai fallback.
 */
function templateNegara(teks) {
  const s = String(teks || '').trim();
  if (!s) return [];

  const hasil = [];
  const re = /(^|\n)\s*(#{1,6}\s*)?([^\n`]+?)\s*\n\s*```[^\n]*\n([\s\S]*?)\n\s*```/g;
  let m;
  while ((m = re.exec(s))) {
    const header = String(m[3] || '').trim();
    const isi = String(m[4] || '').trim();
    if (!isi) continue;
    hasil.push({
      nama: namaDariHeader(header) || 'Indonesia',
      bahasa: bahasaDariHeader(header),
      teks: isi
    });
  }

  // Format lama: flag/nama lalu fence dipisahkan dengan baris kosong.
  if (!hasil.length) {
    const fences = [...s.matchAll(/```[^\n]*\n?([\s\S]*?)\n?\s*```/g)];
    if (fences.length) {
      for (const f of fences) {
        const sebelum = s.slice(0, f.index).split(/\n/).filter(Boolean);
        const header = sebelum[sebelum.length - 1] || '';
        const isi = String(f[1] || '').trim();
        if (isi) hasil.push({ nama: namaDariHeader(header) || 'Indonesia', bahasa: bahasaDariHeader(header), teks: isi });
      }
    }
  }

  if (hasil.length) return hasil;

  return [{ nama: 'Indonesia', bahasa: 'id', teks: s }];
}

/**
 * Kompatibilitas dengan pemanggil lama: kembalikan isi template tanpa
 * header negara/fence. Pemanggil baru sebaiknya memakai templateNegara().
 */
function teksDariTemplate(teks) {
  return templateNegara(teks).map(x => x.teks).filter(Boolean).join('\n\n');
}

/**
 * Judul & deskripsi berbentuk blok per negara + spintax:
 *   ### 🇺🇸 USA
 *   ```text
 *   {A|B} | {C|D}
 *   ```
 * Tiap negara jadi 1 track. Spintax di-spin terpisah per negara
 * dan per kolom. Judul YouTube = blok Indonesia (bila ada),
 * atau negara pertama. Negara lain masuk localizations.
 */
function susunNegara(judulMentah, deskripsiMentah) {
  const spin = require('./spintax');
  const judulAsli = String(judulMentah || '');
  const deskAsli = String(deskripsiMentah || '');
  const tJudul = templateNegara(judulAsli);
  const tDesk = templateNegara(deskAsli);
  const adaBlok = (tJudul.length > 1) || (tJudul.length === 1 && /```/.test(judulAsli))
    || (tDesk.length > 1) || (tDesk.length === 1 && /```/.test(deskAsli));

  if (!adaBlok) {
    const judul = spin.susun(judulAsli);
    const deskripsi = spin.susun(deskAsli);
    return {
      adaBlok: false,
      judul,
      deskripsi,
      tracks: [{ nama: 'Judul & Deskripsi', bahasa: deteksiBahasa(judul + ' ' + deskripsi), judul, deskripsi }]
    };
  }

  const dasar = tJudul.length ? tJudul : tDesk;
  const tracks = dasar.map((t, idx) => {
    const pasangan = tDesk.length
      ? (tDesk.find(x => x.bahasa === t.bahasa && x.nama === t.nama)
        || tDesk.find(x => x.bahasa === t.bahasa)
        || tDesk[idx] || null)
      : null;
    const judulTeks = tJudul.length ? spin.susun(t.teks) : spin.susun(judulAsli);
    const deskTeks = pasangan
      ? spin.susun(pasangan.teks)
      : (tDesk.length ? '' : (tJudul.length ? judulTeks : spin.susun(deskAsli)));
    return {
      nama: t.nama || 'Subtitle',
      bahasa: t.bahasa || 'id',
      judul: judulTeks,
      deskripsi: deskTeks
    };
  });

  // Prioritaskan blok Indonesia sebagai judul utama YouTube (patokan).
  // Blok negara lain tetap jadi localizations. Kalau tidak ada Indonesia,
  // tetap pakai blok pertama seperti sebelumnya.
  const idxId = tracks.findIndex(t => t.bahasa === 'id' || /indonesia/i.test(String(t.nama || '')));
  if (idxId > 0) {
    const idTrack = tracks.splice(idxId, 1)[0];
    tracks.unshift(idTrack);
  }

  const judulYoutube = String(tracks[0] && tracks[0].judul || spin.susun(judulAsli)).trim();
  // Deskripsi utama = negara utama (Indonesia bila ada, atau pertama).
  // Negara lain masuk YouTube localizations (judul & deskripsi).
  const deskripsiYoutube = String(tracks[0] && tracks[0].deskripsi || spin.susun(deskAsli)).trim();

  return { adaBlok: true, judul: judulYoutube, deskripsi: deskripsiYoutube, tracks };
}

function simpanSRT(judul, deskripsi, opsi = {}) {
  try {
    if (!akarSubtitle) return { ok: false, alasan: 'folder subtitle belum disiapkan' };
    const isi = opsi.srt ? String(opsi.srt) : susunSRT(judul, deskripsi, opsi);
    if (!String(isi).trim()) return { ok: false, alasan: 'judul & deskripsi kosong' };

    // Periksa dulu — berkas yang ditulis ke folder aplikasi dijamin berbentuk benar.
    const cek = periksaSRT(isi);
    if (!cek.valid) return { ok: false, alasan: 'SRT tidak lolos pemeriksaan: ' + cek.galat.slice(0, 3).join('; ') };

    const nama = String(opsi.nama || judul || 'subtitle')
      .replace(/[^\w\-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60)
      || 'subtitle';
    const cap = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const berkas = path.join(akarSubtitle, `${nama}-${cap}.srt`);
    // UTF-8 polos (tanpa BOM): inilah bentuk yang paling aman untuk
    // captions.insert YouTube maupun untuk dibuka di Notepad/VLC.
    fs.writeFileSync(berkas, isi, 'utf8');
    return {
      ok: true, berkas, nama: path.basename(berkas),
      jumlahCue: cek.jumlahCue, durasiAkhir: cek.durasiAkhir,
      maksKarakterBaris: cek.maksKarakterBaris, srt: isi
    };
  } catch (e) {
    return { ok: false, alasan: e.message };
  }
}

// ── Bantu: panggil API captions ───────────────────────────────────────
async function ambilToken(channelId) {
  const tokenMod = require('./token');
  const { accessToken } = await tokenMod.tokenAkses(channelId);
  if (!accessToken) throw new Error('access token kosong');
  return accessToken;
}

function pesanGalat(status, teks) {
  let p = String(teks || '').slice(0, 300);
  try { const j = JSON.parse(teks); p = (j.error && j.error.message) || p; } catch (_) {}
  return `YouTube API ${status}: ${p}`;
}

/**
 * Apakah galat ini termasuk "coba lagi nanti" (video masih diproses /
 * layanan sibuk) — bukan galat izin/parameter yang tidak akan berubah.
 */
function galatSementara(status, teks) {
  if (status === 503 || status === 500 || status === 429) return true;
  const t = String(teks || '').toLowerCase();
  return /not ready|processing|try again|temporarily|backend error|precondition|still being|not available yet/.test(t);
}

// ── Pasang caption ke video YouTube (setelah siaran berakhir) ─────────
/**
 * `captions.insert` memakai multipart/related: bagian pertama metadata
 * JSON, bagian kedua isi berkas subtitle.
 *
 * @returns {Promise<{ok:boolean, alasan?:string, id?:string, jumlahCue?:number, cara?:string, percobaan?:number}>}
 */
async function pasangCaption(channelId, videoId, opsi = {}) {
  const judul = String(opsi.judul || '').trim();
  const deskripsi = String(opsi.deskripsi || '').trim();
  if (!channelId || !videoId) return { ok: false, alasan: 'channelId/videoId kosong' };

  const bahasa = String(opsi.bahasa || 'id');
  const namaTrack = String(opsi.namaTrack || 'Judul & Deskripsi').slice(0, 150);

  const isi = opsi.srt && String(opsi.srt).trim()
    ? String(opsi.srt)
    : susunSRT(judul, deskripsi, {
        detikPerCue: opsi.detikPerCue,
        maksCue: opsi.maksCue,
        durasiVideo: opsi.durasiVideo
      });
  if (!String(isi).trim()) return { ok: false, alasan: 'judul & deskripsi kosong — tidak ada yang dijadikan subtitle' };

  const cek = periksaSRT(isi);
  if (!cek.valid) return { ok: false, alasan: 'SRT tidak sah: ' + cek.galat.slice(0, 3).join('; ') };

  let accessToken;
  try { accessToken = await ambilToken(channelId); }
  catch (e) { return { ok: false, alasan: 'token tidak tersedia: ' + e.message }; }

  // ── Hindari track menumpuk: kalau bahasa ini sudah ada, perbarui ──
  let idLama = '';
  try {
    const d = await daftarCaption(channelId, videoId);
    if (d.ok) {
      const sama = d.items.find(it => {
        const sn = it.snippet || {};
        const langSama = String(sn.language || '').toLowerCase() === bahasa.toLowerCase();
        const namaSama = !namaTrack || String(sn.name || '').trim().toLowerCase() === namaTrack.trim().toLowerCase();
        return langSama && namaSama;
      });
      if (sama) idLama = sama.id;
    }
  } catch (_) {}

  const metadata = { snippet: { videoId, language: bahasa, name: namaTrack, isDraft: false } };

  const bodyMultipart = (meta) => {
    const batas = 'ytmads' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    return {
      batas,
      body: [
        `--${batas}`,
        'Content-Type: application/json; charset=UTF-8',
        '',
        JSON.stringify(meta),
        `--${batas}`,
        'Content-Type: application/octet-stream',
        'Content-Transfer-Encoding: binary',
        '',
        isi,
        `--${batas}--`,
        ''
      ].join('\r\n')
    };
  };

  const kirim = async (metode, url, meta) => {
    const { batas, body } = bodyMultipart(meta);
    const r = await fetch(url, {
      method: metode,
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': `multipart/related; boundary=${batas}`,
        Accept: 'application/json'
      },
      body
    });
    const teks = await r.text();
    return { ok: r.ok, status: r.status, teks };
  };

  // ── Percobaan ulang bertahap: video hasil siaran sering masih diproses ──
  const maksCoba = Math.max(1, Number(opsi.maksCoba) || 5);
  const jedaDasar = Math.max(2000, Number(opsi.jedaMs) || 10000);
  let galatTerakhir = '';
  let cara = '';

  for (let coba = 1; coba <= maksCoba; coba++) {
    try {
      let h;
      if (idLama) {
        // Perbarui track yang sudah ada (isinya diganti, bukan ditambah)
        h = await kirim('PUT',
          `https://www.googleapis.com/upload/youtube/v3/captions?part=snippet&uploadType=multipart`,
          { id: idLama, snippet: metadata.snippet });
        cara = 'diperbarui';
        if (!h.ok) {
          // Kalau update ditolak (mis. track terkunci), buang lalu pasang baru.
          const dh = await fetch(`https://www.googleapis.com/youtube/v3/captions?id=${encodeURIComponent(idLama)}`,
            { method: 'DELETE', headers: { Authorization: 'Bearer ' + accessToken } });
          if (dh.ok || dh.status === 404) {
            h = await kirim('POST',
              'https://www.googleapis.com/upload/youtube/v3/captions?part=snippet&uploadType=multipart',
              metadata);
            cara = 'dipasang baru (track lama dibuang)';
          }
        }
      } else {
        h = await kirim('POST',
          'https://www.googleapis.com/upload/youtube/v3/captions?part=snippet&uploadType=multipart',
          metadata);
        cara = 'dipasang';
      }

      if (h.ok) {
        let id = '';
        try { id = (JSON.parse(h.teks).id) || ''; } catch (_) {}
        return { ok: true, id, cara, percobaan: coba, jumlahCue: cek.jumlahCue, durasiAkhir: cek.durasiAkhir };
      }

      galatTerakhir = pesanGalat(h.status, h.teks);
      // Galat izin/parameter tidak akan berubah kalau diulang → berhenti.
      if (!galatSementara(h.status, h.teks)) {
        return { ok: false, alasan: galatTerakhir, percobaan: coba };
      }
      if (opsi.onProgres) opsi.onProgres(`percobaan ${coba} gagal (${galatTerakhir}) — menunggu video selesai diproses…`);
    } catch (e) {
      galatTerakhir = e.message;
      if (opsi.onProgres) opsi.onProgres(`percobaan ${coba} gagal (${e.message})`);
    }
    if (coba < maksCoba) await new Promise(r => setTimeout(r, jedaDasar * coba));
  }

  return { ok: false, alasan: `${maksCoba}x percobaan gagal — ${galatTerakhir}`, percobaan: maksCoba };
}

/** Daftar caption yang sudah terpasang di sebuah video (untuk verifikasi). */
async function daftarCaption(channelId, videoId) {
  try {
    const accessToken = await ambilToken(channelId);
    const r = await fetch(
      `https://www.googleapis.com/youtube/v3/captions?part=snippet&videoId=${encodeURIComponent(videoId)}`,
      { headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' } }
    );
    if (!r.ok) return { ok: false, alasan: pesanGalat(r.status, await r.text().catch(() => '')) };
    const j = await r.json().catch(() => ({}));
    return { ok: true, items: j.items || [] };
  } catch (e) {
    return { ok: false, alasan: e.message };
  }
}

/** Hapus caption milik channel (dipakai saat track lama perlu dibuang). */
async function hapusCaption(channelId, captionId) {
  try {
    const accessToken = await ambilToken(channelId);
    const r = await fetch(`https://www.googleapis.com/youtube/v3/captions?id=${encodeURIComponent(captionId)}`,
      { method: 'DELETE', headers: { Authorization: 'Bearer ' + accessToken } });
    if (r.ok || r.status === 404) return { ok: true };
    return { ok: false, alasan: pesanGalat(r.status, await r.text().catch(() => '')) };
  } catch (e) {
    return { ok: false, alasan: e.message };
  }
}

/**
 * Pasang judul & deskripsi per bahasa ke video lewat videos.update
 * `localizations` — BUKAN captions/SRT.
 *
 * YouTube hanya menerima satu entri per kode bahasa. Negara yang
 * jatuh ke kode sama (USA + India = en) memakai entri pertama.
 * Bahasa default (snippet) tidak diulang di objek localizations.
 */
// YouTube localizations memakai satu entri per bahasa.
// Template user boleh membedakan negara (USA/UK/Canada/Australia),
// tetapi semuanya tetap satu localization bahasa Inggris di YouTube.
// Normalisasi ini juga mencegah satu kode regional yang tidak diterima
// Studio/API membuat seluruh PUT localizations gagal.
// Kode yang punya kolom di Studio > Translations.
// en-AU / en-CA / en-NZ / en-IE tidak ada kolomnya. Satu kode ilegal
// membuat YouTube menolak SELURUH localizations, jadi hasilnya nol.
const KODE_STUDIO = new Set([
  'en', 'en-GB', 'id', 'ms', 'de', 'fr', 'fr-CA', 'es', 'es-MX', 'es-419',
  'pt', 'pt-BR', 'it', 'nl', 'ja', 'ko', 'zh-CN', 'zh-TW', 'zh-Hans', 'zh-Hant',
  'ru', 'vi', 'th', 'tr', 'pl', 'uk', 'ar', 'hi', 'fil', 'cs', 'da', 'fi', 'sv', 'no',
  'af', 'am', 'az', 'be', 'bg', 'bn', 'bs', 'ca', 'el', 'et', 'eu', 'fa', 'gl', 'gu',
  'he', 'hr', 'hu', 'hy', 'is', 'ka', 'kk', 'km', 'kn', 'ky', 'lo', 'lt', 'lv',
  'mk', 'ml', 'mn', 'mr', 'my', 'ne', 'pa', 'ro', 'si', 'sk', 'sl', 'sq', 'sr',
  'sw', 'ta', 'te', 'ur', 'uz', 'zu', 'cy', 'iw'
]);

function normalisasiKodeLokalizasi(kode) {
  const k = String(kode || 'id').trim().replace(/_/g, '-');
  if (!k) return 'id';
  const rendah = k.toLowerCase();
  // Australia/Kanada/Selandia Baru/Irlandia = English. UK tetap en-GB.
  const tetap = {
    'en': 'en', 'en-us': 'en', 'en-au': 'en', 'en-ca': 'en', 'en-nz': 'en', 'en-ie': 'en',
    'en-in': 'en', 'en-sg': 'en', 'en-ph': 'en', 'en-za': 'en',
    'en-gb': 'en-GB',
    'pt': 'pt', 'pt-pt': 'pt', 'pt-br': 'pt-BR',
    'es': 'es', 'es-mx': 'es-MX', 'es-419': 'es-419',
    'zh': 'zh-CN', 'zh-cn': 'zh-CN', 'zh-hans': 'zh-Hans',
    'zh-tw': 'zh-TW', 'zh-hant': 'zh-Hant',
    'fr': 'fr', 'fr-ca': 'fr-CA',
    'id': 'id', 'ms': 'ms', 'de': 'de', 'it': 'it', 'nl': 'nl',
    'ja': 'ja', 'ko': 'ko', 'tr': 'tr', 'ru': 'ru', 'vi': 'vi', 'th': 'th',
    'pl': 'pl', 'uk': 'uk', 'ar': 'ar', 'hi': 'hi', 'fil': 'fil',
    'cs': 'cs', 'da': 'da', 'fi': 'fi', 'sv': 'sv', 'no': 'no',
    'iw': 'he', 'he': 'he'
  };
  if (tetap[rendah]) return tetap[rendah];
  const bagian = rendah.split('-');
  if (bagian.length >= 2) return bagian[0] + '-' + bagian[1].toUpperCase();
  return rendah;
}

function kodeBolehStudio(kode) {
  return KODE_STUDIO.has(normalisasiKodeLokalizasi(kode));
}

function teksSama(a, b) {
  return String(a || '').trim() === String(b || '').trim();
}

/** Apakah localization YouTube sudah berisi SEMUA kolom yang diminta. */
function kolomLengkap(loc, peta) {
  const ada = loc && typeof loc === 'object' ? loc : {};
  const kurang = [];
  for (const kode of Object.keys(peta || {})) {
    const target = peta[kode] || {};
    const punya = ada[kode] || ada[String(kode).toLowerCase()] || ada[String(kode).toUpperCase()];
    if (!punya || !String(punya.title || '').trim()) {
      kurang.push(kode);
      continue;
    }
    if (target.title && !teksSama(punya.title, target.title)) kurang.push(kode + '≠judul');
  }
  return { ok: kurang.length === 0, kurang, jumlah: Object.keys(ada).length };
}

function petaLokalizasi(tracks, bahasaUtama) {
  const utama = normalisasiKodeLokalizasi(bahasaUtama || 'id');
  const peta = {};
  const dipakai = [];
  const dilewati = [];
  for (const track of Array.isArray(tracks) ? tracks : []) {
    const kodeAsli = String(track.bahasa || '').trim() || 'id';
    const kode = normalisasiKodeLokalizasi(kodeAsli);
    const judul = bersihkanTeks(track.judul || '').trim().slice(0, 100);
    const deskripsi = bersihkanTeks(track.deskripsi || '').trim().slice(0, 5000);
    if (!judul && !deskripsi) { dilewati.push(`${track.nama || kodeAsli}: kosong`); continue; }
    if (!kodeBolehStudio(kode)) {
      dilewati.push(`${track.nama || kodeAsli}: ${kodeAsli} tidak punya kolom Studio, tidak dikirim`);
      continue;
    }
    if (kode === utama) { dilewati.push(`${track.nama || kodeAsli}: bahasa utama (snippet)`); continue; }
    if (peta[kode]) {
      dilewati.push(`${track.nama || kodeAsli}: bahasa ${kode} sudah dipakai oleh ${peta[kode]._nama || kode}`);
      continue;
    }
    peta[kode] = {
      title: judul || kode.toUpperCase(),
      description: deskripsi || judul || '',
      _nama: track.nama || kodeAsli
    };
    dipakai.push({ kode, nama: track.nama || kodeAsli, kodeAsli });
  }
  // _nama hanya metadata internal; jangan pernah dikirim ke YouTube.
  for (const kode of Object.keys(peta)) delete peta[kode]._nama;
  return { peta, dipakai, dilewati, bahasaUtama: utama };
}

async function pasangLokalizasi(channelId, videoId, opsi = {}) {
  if (!channelId || !videoId) return { ok: false, alasan: 'channelId/videoId kosong' };
  const tracks = Array.isArray(opsi.tracks) ? opsi.tracks : [];
  if (!tracks.length) return { ok: false, alasan: 'tidak ada judul/deskripsi negara' };

  const bahasaUtama = normalisasiKodeLokalizasi(opsi.bahasaUtama || (tracks[0] && tracks[0].bahasa) || 'id');
  const judulUtama = bersihkanTeks(opsi.judul || (tracks[0] && tracks[0].judul) || '').trim().slice(0, 100);
  const deskUtama = bersihkanTeks(opsi.deskripsi || (tracks[0] && tracks[0].deskripsi) || '').trim().slice(0, 5000);
  const { peta, dipakai, dilewati } = petaLokalizasi(tracks, bahasaUtama);

  const kred = require('./kredensial');
  const tokenMod = require('./token');
  const maksCoba = Math.max(1, Number(opsi.maksCoba) || 1);
  const jedaDasar = Math.max(1000, Number(opsi.jedaMs) || 0);
  const hanyaCek = opsi.hanyaCek === true;
  const wajibPut = opsi.wajibPut === true;
  let galatTerakhir = '';
  let putDipakai = false;

  for (let coba = 1; coba <= maksCoba; coba++) {
    try {
      const { accessToken } = await tokenMod.tokenAkses(channelId);
      const rg = await fetch(
        `https://www.googleapis.com/youtube/v3/videos?part=snippet,localizations&id=${encodeURIComponent(videoId)}`,
        { headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' } }
      );
      if (!rg.ok) {
        galatTerakhir = pesanGalat(rg.status, await rg.text().catch(() => ''));
        if (rg.status === 403 && /quota|dailyLimit/i.test(galatTerakhir)) {
          return { ok: false, alasan: galatTerakhir, percobaan: coba, dipakai, dilewati, berhentiKuota: true, putDipakai };
        }
      } else {
        const jg = await rg.json().catch(() => ({}));
        const it = jg.items && jg.items[0];
        if (!it || !it.snippet) {
          galatTerakhir = 'video belum siap dibaca (snippet kosong)';
        } else {
          const lama = it.localizations || {};
          const cek = kolomLengkap(lama, peta);
          if (cek.ok && !wajibPut) {
            return {
              ok: true,
              jumlah: cek.jumlah,
              bahasaUtama,
              dipakai,
              dilewati,
              percobaan: coba,
              sudahAda: true,
              putDipakai: false
            };
          }
          if (hanyaCek) {
            return {
              ok: false,
              alasan: cek.kurang.length
                ? ('kolom belum lengkap: ' + cek.kurang.join(', '))
                : 'belum lengkap',
              kurang: cek.kurang,
              jumlah: cek.jumlah,
              percobaan: coba,
              dipakai,
              dilewati,
              putDipakai: false
            };
          }

          const snippet = {
            title: judulUtama || it.snippet.title || 'Untitled',
            description: deskUtama || it.snippet.description || '',
            categoryId: it.snippet.categoryId,
            tags: it.snippet.tags || [],
            defaultLanguage: bahasaUtama,
            defaultAudioLanguage: bahasaUtama
          };
          const localizations = Object.assign({}, lama, peta);
          delete localizations[bahasaUtama];
          delete localizations[String(bahasaUtama).toLowerCase()];
          for (const kode of Object.keys(localizations)) {
            if (!kodeBolehStudio(kode)) delete localizations[kode];
          }

          await kred.fetchYt(channelId, 'https://www.googleapis.com/youtube/v3/videos?part=snippet,localizations', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: videoId, snippet, localizations })
          });
          putDipakai = true;

          // HTTP 200 tidak cukup. YouTube sering menerima lalu membuang
          // terjemahan selama broadcast masih live/upcoming.
          const rb = await fetch(
            `https://www.googleapis.com/youtube/v3/videos?part=snippet,localizations&id=${encodeURIComponent(videoId)}`,
            { headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' } }
          );
          const jb = await rb.json().catch(() => ({}));
          if (!rb.ok) {
            galatTerakhir = 'PUT lolos tapi baca ulang gagal: ' + pesanGalat(rb.status, JSON.stringify(jb));
          } else {
            const kembali = (jb.items && jb.items[0] && jb.items[0].localizations) || {};
            const bukti = kolomLengkap(kembali, peta);
            const bahasaKembali = jb.items && jb.items[0] && jb.items[0].snippet && jb.items[0].snippet.defaultLanguage;
            if (!bukti.ok) {
              galatTerakhir = 'YouTube tidak menyimpan kolom: ' + (bukti.kurang.join(', ') || 'kosong') +
                (bahasaKembali ? '' : ' · defaultLanguage kosong');
            } else {
              return {
                ok: true,
                tersimpan: true,
                jumlah: Object.keys(peta).length,
                bahasaUtama,
                dipakai,
                dilewati,
                percobaan: coba,
                putDipakai: true,
                kurangSebelum: cek.kurang
              };
            }
          }
        }
      }
    } catch (e) {
      galatTerakhir = e.message;
      if (/quota|dailyLimit|exceeded/i.test(String(e.message))) {
        return { ok: false, alasan: galatTerakhir, percobaan: coba, dipakai, dilewati, berhentiKuota: true, putDipakai };
      }
    }
    if (opsi.onProgres) opsi.onProgres(`percobaan ${coba} gagal (${galatTerakhir})`);
    if (coba < maksCoba && jedaDasar) await new Promise(r => setTimeout(r, jedaDasar * coba));
  }

  return { ok: false, alasan: `${maksCoba}x percobaan gagal — ${galatTerakhir}`, percobaan: maksCoba, dipakai, dilewati, putDipakai };
}
/** Deteksi bahasa dari judul/deskripsi. Mengikuti teks utama.

 * Prioritas: skrip non-Latin, lalu skor kata umum untuk Latin.

 * Default: en jika tidak jelas (bukan id paksa).

 */

function deteksiBahasa(teks) {

  const t = String(teks || "").trim();

  if (!t) return "en";



  // Skrip non-Latin

  if (/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(t)) return "ar"; // Arab

  if (/[\u0590-\u05FF]/.test(t)) return "he"; // Ibrani

  if (/[\u4E00-\u9FFF]/.test(t)) return "zh-CN"; // China

  if (/[\u3040-\u309F\u30A0-\u30FF]/.test(t)) return "ja"; // Jepang

  if (/[\uAC00-\uD7AF]/.test(t)) return "ko"; // Korea

  if (/[\u0E00-\u0E7F]/.test(t)) return "th"; // Thai

  if (/[\u0400-\u04FF]/.test(t)) return "ru"; // Sirilik (Rusia)

  if (/[\u0900-\u097F]/.test(t)) return "hi"; // Hindi

  if (/[\u0B80-\u0BFF]/.test(t)) return "ta"; // Tamil (contoh)

  if (/[\u0980-\u09FF]/.test(t)) return "bn"; // Bengali



  // Latin: skor berdasarkan kata umum

  const rendah = t.toLowerCase();

  const kata = rendah.split(/[^a-z\u00C0-\u024F]+/).filter(k => k.length > 1);

  if (!kata.length) return "en";



  const kamus = {

    en: new Set(["the","and","of","to","a","in","is","for","that","with","on","as","by","this","be","or","from","at","an","are","was","were","you","your","it","its","not","but","have","has","had","will","can","all","new","video","live","stream","how","what","why","when","where","who","best","top","free","full","official","music","song","episode","part","watch","now","today","latest"]),

    id: new Set(["yang","dan","di","ke","dari","ini","itu","dengan","untuk","atau","adalah","pada","akan","tidak","bisa","juga","sudah","ada","saya","kami","kita","mereka","video","live","streaming","judul","deskripsi","cara","tips","terbaik","full","episode","bagian","nonton","sekarang","hari","baru","gratis","resmi"]),

    ms: new Set(["yang","dan","di","ke","dari","ini","itu","dengan","untuk","atau","adalah","pada","akan","tidak","boleh","juga","sudah","ada","saya","kami","kita","video","langsung","strim"]),

    es: new Set(["el","la","de","que","y","a","en","un","ser","se","no","haber","por","con","su","para","como","estar","tener","le","lo","todo","pero","mas","hacer","o","poder","decir","este","ir","otro","video","en","vivo","como","mejor"]),

    fr: new Set(["le","la","de","et","a","les","des","un","une","est","en","que","pour","dans","ce","il","elle","on","pas","plus","tout","faire","avec","son","sa","ses","video","direct","comment"]),

    de: new Set(["der","die","das","und","in","den","von","zu","mit","auf","ist","ein","eine","nicht","auch","video","live","wie","beste"]),

    pt: new Set(["o","a","de","que","e","do","da","em","um","para","com","nao","uma","os","as","video","ao","vivo","como","melhor"]),

    it: new Set(["il","la","di","e","che","a","in","un","per","con","non","una","video","diretta","come","migliore"]),

    nl: new Set(["de","het","een","en","van","in","is","op","te","voor","met","video","live","hoe"]),

    tr: new Set(["ve","bir","bu","da","de","icin","ile","o","ne","video","canli","nasil"])

  };



  const skor = {};

  for (const lang of Object.keys(kamus)) skor[lang] = 0;



  for (const k of kata) {

    for (const [lang, set] of Object.entries(kamus)) {

      if (set.has(k)) skor[lang]++;

    }

  }



  let terbaik = "en";

  let max = 0;

  for (const [lang, s] of Object.entries(skor)) {

    if (s > max) {

      max = s;

      terbaik = lang;

    }

  }



  // Jika skor rendah, cek pola khas

  if (max < 2) {

    if (/\b(yang|dan|di|untuk|dengan|ini|itu|adalah|akan|tidak)\b/i.test(rendah)) return "id";

    if (/\b(the|and|of|to|in|for|with|this|that)\b/i.test(rendah)) return "en";

    return "en"; // default aman

  }



  return terbaik;

}



module.exports = {
  setAkar, getAkar,
  bersihkanTeks, bungkusBaris, stempel,
  susunSRT, periksaSRT, simpanSRT, teksDariTemplate, templateNegara, bahasaDariHeader, susunNegara,
  petaLokalizasi, pasangLokalizasi, normalisasiKodeLokalizasi, kodeBolehStudio, kolomLengkap,
  pasangCaption, daftarCaption, hapusCaption, deteksiBahasa
};
