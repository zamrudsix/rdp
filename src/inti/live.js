// ═══════════════════════════════════════════════════════════
//  YTmads Studio — MESIN LIVE STREAMING (mode COPY)
//
//  Prinsip utama (sesuai permintaan):
//    • Video sudah disiapkan sendiri oleh pengguna (9:16 atau 16:9).
//    • FFmpeg TIDAK mengubah ukuran / rasio / memberi efek apa pun.
//    • Jalur utama =  -c:v copy  (tanpa encode ulang) → sangat ringan,
//      hemat CPU, bisa banyak stream sekaligus.
//    • Kalau berkas sumbernya TIDAK layak di-copy (bukan H.264,
//      VFR, timestamp rusak), otomatis dialihkan ke encode ulang
//      TANPA mengubah resolusi — dan alasannya ditulis ke log.
//
//  Sumber aset: berkas di PC (path) atau tautan Google Drive/URL.
// ═══════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const logbuf = require('./logbuf');
const gdrive = require('./gdrive');
const db = require('./db');
const kategori = require('./kategori');
const teks = require('./teks');

// ── Keadaan modul ─────────────────────────────────────────────────────
let ffmpegPath = 'ffmpeg';
let ffprobePath = 'ffprobe';
const siaran = new Map();          // id -> objek siaran
// POIN 7 — channel yang SEDANG menyiapkan siaran (dipakai pengaman
// anti-siaran-ganda; tanpa ini dua klik cepat bisa lolos bersamaan).
const sedangSiapkan = new Set();
let nomor = 0;
let akarFFmpeg = '';

function setFFmpegPaths(akarApp) {
  akarFFmpeg = akarApp;
  const kandidatFF = [
    path.join(akarApp, 'ffmpeg.exe'), path.join(akarApp, 'bin', 'ffmpeg.exe'),
    path.join(akarApp, 'ffmpeg', 'ffmpeg.exe'), path.join(akarApp, 'ffmpeg'),
    path.join(akarApp, 'ffmpeg.exe'), path.join(akarApp, 'bin', 'ffmpeg')
  ];
  const kandidatFP = [
    path.join(akarApp, 'ffprobe.exe'), path.join(akarApp, 'bin', 'ffprobe.exe'),
    path.join(akarApp, 'ffprobe'), path.join(akarApp, 'bin', 'ffprobe')
  ];

  // ── POIN 8 — AKAR BUG "video CBR malah di-encode ulang" ───────────────
  //  Dulu pemilihan hanya memakai fs.existsSync(): berkas .exe yang ADA
  //  tapi TIDAK BISA DIJALANKAN (rusak, terblokir antivirus, atau berkas
  //  Linux yang dicoba dijalankan) langsung dipilih. Akibatnya ffprobe
  //  gagal jalan → kelayakan copy tidak diketahui → siaran jatuh ke
  //  encode ulang yang jauh lebih berat, padahal berkasnya sebenarnya
  //  layak copy. Sekarang kandidat diuji dulu (dijalankan sekali dengan
  //  `-version`, hasilnya di-cache), dan hanya yang BENAR-BENAR jalan
  //  yang dipakai.
  let adaTapiTidakJalan = '';
  for (const k of kandidatFF) { try { if (bisaJalankan(k)) { ffmpegPath = k; break; } } catch (_) {} }
  for (const k of kandidatFP) { try { if (bisaJalankan(k)) { ffprobePath = k; break; } } catch (_) {} }

  // ikut folder induk (pola portabel: exe se-folder peluncur)
  const induk = path.dirname(akarApp);
  if (!ffmpegAda()) {
    for (const n of ['ffmpeg.exe', 'ffmpeg']) {
      const k = path.join(induk, n);
      try { if (bisaJalankan(k)) { ffmpegPath = k; break; } } catch (_) {}
    }
  }
  if (!ffprobeAda()) {
    for (const n of ['ffprobe.exe', 'ffprobe']) {
      const k = path.join(induk, n);
      try { if (bisaJalankan(k)) { ffprobePath = k; break; } } catch (_) {}
    }
  }
  // Cadangan: FFmpeg yang sudah terpasang di PATH sistem
  if (!ffmpegAda()) {
    const k = cariDiPath(process.platform === 'win32' ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg'], true);
    if (k) ffmpegPath = k;
  }
  if (!ffprobeAda()) {
    const k = cariDiPath(process.platform === 'win32' ? ['ffprobe.exe', 'ffprobe'] : ['ffprobe'], true);
    if (k) ffprobePath = k;
  }

  // Kalau tidak ada satu pun yang bisa dijalankan tapi berkasnya ada,
  // tetap tunjuk berkas itu supaya pesan galatnya menunjuk berkas yang benar.
  if (!ffmpegAda()) for (const k of kandidatFF) { try { if (fs.existsSync(k)) { ffmpegPath = k; adaTapiTidakJalan = adaTapiTidakJalan || k; break; } } catch (_) {} }
  if (!ffprobeAda()) for (const k of kandidatFP) { try { if (fs.existsSync(k)) { ffprobePath = k; adaTapiTidakJalan = adaTapiTidakJalan || k; break; } } catch (_) {} }

  if (adaTapiTidakJalan) {
    console.log(`[Live] PERHATIAN: ${adaTapiTidakJalan} ada tapi TIDAK BISA DIJALANKAN — ` +
      'mode copy tidak bisa diperiksa sehingga siaran akan di-encode ulang. ' +
      'Ganti dengan ffmpeg/ffprobe yang benar.');
  }
  return { ffmpegPath, ffprobePath, ffmpegOk: ffmpegAda(), ffprobeOk: ffprobeAda() };
}

// ── Apakah biner ini BENAR-BENAR bisa dijalankan? ─────────────────────
//  Diambil dari modul bersama main/biner.js supaya mesin live & mesin
//  antrian (queue.js) memakai aturan yang sama persis.
const biner = require('./biner');
const bisaJalankan = biner.bisaJalankan;

// Cari berkas ffmpeg di folder-folder PATH (tanpa memanggil shell).
// cekJalan=true → hanya diterima kalau binernya benar-benar bisa dijalankan.
function cariDiPath(daftarNama, cekJalan = false) {
  const folder = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const f of folder) {
    for (const n of daftarNama) {
      const k = path.join(f, n);
      try {
        if (!fs.existsSync(k)) continue;
        if (cekJalan && !bisaJalankan(k)) continue;
        return k;
      } catch (_) {}
    }
  }
  return '';
}

function getFFmpegPath() { return ffmpegPath; }
function getFFprobePath() { return ffprobePath; }

// ── POIN 8 — "ada" berarti BENAR-BENAR BISA DIJALANKAN ───────────────
//  Dulu hanya fs.existsSync(). Berkas yang ada tapi rusak/terblokir
//  dianggap "ada", lalu ffprobe gagal → siaran di-encode ulang padahal
//  berkasnya layak copy. Sekarang keberadaannya diuji dengan menjalankan
//  `-version` sekali (hasilnya di-cache).
function ffmpegAda() { return bisaJalankan(ffmpegPath); }
function ffprobeAda() { return bisaJalankan(ffprobePath); }

// Ringkasan alat untuk ditampilkan/di-log (memudahkan user memeriksa).
function infoAlat() {
  return {
    ffmpeg: ffmpegPath, ffmpegOk: ffmpegAda(),
    ffprobe: ffprobePath, ffprobeOk: ffprobeAda(),
    akar: akarFFmpeg
  };
}

// ── Periksa berkas sumber: layak di-copy atau tidak ───────────────────
function jalankanFFprobe(berkas, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(ffprobePath, [
      '-v', 'error', '-print_format', 'json',
      '-show_format', '-show_streams', berkas
    ], { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) return resolve({ ok: false, galat: err.message });
      try { resolve({ ok: true, data: JSON.parse(stdout) }); }
      catch (e) { resolve({ ok: false, galat: 'keluaran ffprobe tidak terbaca' }); }
    });
  });
}

// ── POIN 8: ANALISIS PAKET VIDEO (keyframe + timestamp/VFR) ───────────
//
//  Ini pengganti pemeriksaan lama yang cuma membandingkan r_frame_rate dan
//  avg_frame_rate — cara itu TERBUKTI LOLOS untuk berkas VFR ringan
//  (diuji: berkas dengan jitter timestamp 0.05s tidak tertangkap, padahal
//  mode copy-nya lalu tersendat di YouTube).
//
//  Cara yang benar: baca timestamp tiap paket video (30 detik pertama saja
//  supaya tetap cepat, ± 1 detik proses), lalu:
//    • jarak antar-keyframe terbesar  → YouTube minta maksimal 4 detik
//    • selisih PTS antar-paket        → kalau tidak rata = VFR
//  Hasilnya dipakai untuk memutuskan copy atau encode.
function analisaPaketVideo(berkas, opsi = {}) {
  const detik = Math.max(5, Math.min(60, Number(opsi.detik) || 30));
  return new Promise((resolve) => {
    execFile(ffprobePath, [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'packet=pts_time,flags',
      '-read_intervals', `%+${detik}`,
      '-of', 'json', berkas
    ], { timeout: opsi.timeout || 25000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) return resolve({ ok: false, galat: err.message });
      let j;
      try { j = JSON.parse(stdout); } catch (_) { return resolve({ ok: false, galat: 'keluaran ffprobe tidak terbaca' }); }
      const paket = (j.packets || [])
        .map(p => ({ t: Number(p.pts_time), k: String(p.flags || '').includes('K') }))
        .filter(p => Number.isFinite(p.t))
        .sort((a, b) => a.t - b.t);
      if (paket.length < 3) {
        return resolve({ ok: true, jumlahPaket: paket.length, intervalKeyframeMaks: 0, vfr: false, rasioJitter: 0 });
      }

      // 1) jarak keyframe terbesar
      const kf = paket.filter(p => p.k).map(p => p.t);
      let intervalKeyframeMaks = 0;
      for (let i = 1; i < kf.length; i++) intervalKeyframeMaks = Math.max(intervalKeyframeMaks, kf[i] - kf[i - 1]);

      // 2) selisih PTS antar-paket → ukuran kereguleran (VFR)
      const delta = [];
      for (let i = 1; i < paket.length; i++) {
        const d = paket[i].t - paket[i - 1].t;
        if (d > 0) delta.push(d);
      }
      delta.sort((a, b) => a - b);
      const deltaMin = delta[0] || 0;
      const deltaMaks = delta[delta.length - 1] || 0;
      const deltaRata = delta.length ? delta.reduce((s, d) => s + d, 0) / delta.length : 0;
      // rasioJitter: 0 = timestamp sempurna rata. >0,5 = jelas tidak rata.
      const rasioJitter = deltaRata > 0 ? Math.round(((deltaMaks - deltaMin) / deltaRata) * 1000) / 1000 : 0;
      // Ambang 0,5 dipilih dari pengukuran: berkas CFR sungguhan menghasilkan
      // 0 (delta semuanya sama), sedangkan VFR ringan 0.05s menghasilkan 1,0.
      const vfr = rasioJitter > 0.5;

      return resolve({
        ok: true,
        jumlahPaket: paket.length,
        intervalKeyframeMaks: Math.round(intervalKeyframeMaks * 100) / 100,
        deltaMin: Math.round(deltaMin * 10000) / 10000,
        deltaMaks: Math.round(deltaMaks * 10000) / 10000,
        deltaRata: Math.round(deltaRata * 10000) / 10000,
        rasioJitter, vfr
      });
    });
  });
}

// Aturan kelayakan copy (ringan & aman untuk YouTube):
//   video H.264, audio AAC/MP3 (atau tanpa audio), fps tetap, ada bitrate
async function periksaSumber(berkas) {
  const nama = path.basename(berkas);
  if (!fs.existsSync(berkas)) return { bisaCopy: false, alasan: 'Berkas tidak ditemukan', nama };
  if (!ffprobeAda()) {
    return {
      bisaCopy: true, alasan: 'ffprobe tidak ada — kelayakan copy tidak bisa diperiksa',
      nama, mencurigakan: true, catatan: 'letakkan ffprobe.exe se-folder aplikasi',
      // POIN 8 — tanpa ffprobe kita TIDAK tahu apakah berkas punya audio.
      //  `punyaAudio: null` = belum diketahui → ffmpeg diminta MENYANDIKAN
      //  ulang audio ke AAC, bukan membuangnya. Dulu di kondisi ini
      //  argumen `-an` dipakai sehingga siaran berjalan TANPA SUARA.
      punyaAudio: null
    };
  }

  const r = await jalankanFFprobe(berkas);
  if (!r.ok) return { bisaCopy: false, alasan: 'ffprobe gagal membaca berkas: ' + r.galat, nama };

  const d = r.data;
  const v = (d.streams || []).find(s => s.codec_type === 'video');
  const a = (d.streams || []).find(s => s.codec_type === 'audio');
  if (!v) return { bisaCopy: false, alasan: 'Tidak ada aliran video di berkas ini', nama };

  const codecV = String(v.codec_name || '').toLowerCase();
  const codecA = a ? String(a.codec_name || '').toLowerCase() : '';
  const lebar = Number(v.width || 0);
  const tinggi = Number(v.height || 0);
  const bacaFps = (nilai) => {
    const s = String(nilai || '');
    const m = s.match(/^(\d+)\/(\d+)$/);
    if (m) { const n = Number(m[1]), dd = Number(m[2]); return dd ? Math.round(n / dd * 100) / 100 : 0; }
    return Number(s) || 0;
  };
  const fpsRata = bacaFps(v.r_frame_rate);
  // POIN 8 — VFR dideteksi dengan membandingkan r_frame_rate (mode) dan
  //  avg_frame_rate (rata-rata). Kalau berbeda, timestamp-nya tidak rata;
  //  mode copy akan menghasilkan siaran tersendat/gagal → dialihkan encode.
  const fpsRataRata = bacaFps(v.avg_frame_rate);
  const bitrate = Number(d.format && d.format.bit_rate ? d.format.bit_rate : 0);
  const durasi = Number(d.format && d.format.duration ? d.format.duration : 0);
  const formatNama = String((d.format && d.format.format_name) || '').toLowerCase();

  const masalah = [];
  const peringatan = [];
  if (codecV !== 'h264') masalah.push(`video ${codecV || '?'} bukan H.264`);
  if (codecA && !['aac', 'mp3'].includes(codecA)) masalah.push(`audio ${codecA} bukan AAC/MP3`);
  if (!fpsRata) masalah.push('frame rate tidak terbaca');
  else if (Math.abs(fpsRata - Math.round(fpsRata)) > 0.5) masalah.push(`frame rate tidak tetap (${fpsRata})`);
  if (fpsRata && fpsRataRata && Math.abs(fpsRataRata - fpsRata) > Math.max(0.5, fpsRata * 0.01)) {
    masalah.push(`frame rate tidak tetap / VFR (mode ${fpsRata} vs rata-rata ${fpsRataRata})`);
  }

  const rasio = tinggi ? (lebar / tinggi) : 0;
  let orientasi = 'tidak diketahui';
  if (rasio > 0) {
    if (Math.abs(rasio - 9 / 16) < 0.02) orientasi = 'vertikal 9:16';
    else if (Math.abs(rasio - 16 / 9) < 0.02) orientasi = 'mendatar 16:9';
    else if (rasio < 1) orientasi = 'vertikal';
    else if (rasio > 1) orientasi = 'mendatar';
    else orientasi = 'kotak 1:1';
  }

  // Jarak keyframe & kereguleran timestamp hanya diperiksa kalau berkasnya
  // memang layak copy (kalau tidak, toh akan di-encode ulang).
  let keyframeDetik = 0;
  let vfr = false;
  let rasioJitter = 0;
  if (masalah.length === 0) {
    const pk = await analisaPaketVideo(berkas);
    if (pk.ok) {
      keyframeDetik = pk.intervalKeyframeMaks || 0;
      rasioJitter = pk.rasioJitter || 0;
      vfr = !!pk.vfr;
      if (vfr) {
        masalah.push(`timestamp tidak rata / VFR (selisih ${rasioJitter}x dari rata-rata) — ` +
          'mode copy akan tersendat di YouTube');
      }
      if (keyframeDetik > 4) {
        peringatan.push(`jarak keyframe ${keyframeDetik}s (>4s) — YouTube menyarankan maksimal 4s; ` +
          'siaran tetap jalan tapi bisa tersendat saat berpindah posisi');
      }
    }
  }

  return {
    nama,
    bisaCopy: masalah.length === 0,
    alasan: masalah.length ? masalah.join('; ') : 'layak di-copy (H.264, timestamp bersih)',
    masalah,
    peringatan,
    codecVideo: codecV, codecAudio: codecA,
    // POIN 8 — `punyaAudio: false` = berkas memang TANPA audio (baru boleh
    // pakai -an). Kalau true/undefined, audio jangan pernah dibuang diam-diam.
    punyaAudio: !!a,
    format: formatNama,
    lebar, tinggi, rasio: Math.round(rasio * 1000) / 1000, orientasi,
    fps: fpsRata, fpsRataRata, keyframeDetik, vfr, rasioJitter,
    bitrate, bitrateMbps: bitrate ? Math.round(bitrate / 100000 * 10) / 100 : 0,
    durasi, durasiJam: durasi ? Math.round(durasi / 3600 * 100) / 100 : 0,
    resolusi: lebar && tinggi ? `${lebar}x${tinggi}` : ''
  };
}

function opsiOriginal(orientasi) {
  const s = String(orientasi || '').toLowerCase().trim();
  return !s || s === 'original' || s.includes('asli') || s.includes('apa adanya');
}

function opsiMauVertikal(orientasi) {
  if (opsiOriginal(orientasi)) return false;
  const s = String(orientasi || '').toLowerCase();
  return s.includes('vertikal') || s.includes('tegak') || s.includes('9:16') || s.includes('9/16');
}

function sumberSudahVertikal(info = {}) {
  const w = Number(info.lebar) || 0;
  const h = Number(info.tinggi) || 0;
  if (w && h) return h > w;
  return String(info.orientasi || '').toLowerCase().includes('vertikal');
}

/** 16:9 / mendatar + target vertikal → harus di-encode ke 1080x1920. */
function perluPaksaVertikal(opsi = {}, info = {}) {
  if (opsiOriginal(opsi.orientasi)) return false;
  return opsiMauVertikal(opsi.orientasi) && !sumberSudahVertikal(info);
}

// ── Susun argumen FFmpeg ──────────────────────────────────────────────
//  mode: 'copy' (utama) | 'encode' (cadangan)
//  paksaVertikal: video 16:9 dipaksa jadi 9:16 (1080x1920)
/** Daftar putar concat: video yang sama berulang, putaran pertama mulai di `startDetik`. */
function daftarPutar(berkas, startDetik, durasi) {
  const penuh = path.resolve(berkas);
  const baris = `file '${penuh.replace(/'/g, "'\\''")}'`;
  const ulang = Math.min(20000, Math.ceil((30 * 86400) / durasi));   // cukup untuk berhari-hari
  const nama = crypto.createHash('md5').update(`${penuh}|${startDetik}`).digest('hex');
  const tujuan = path.join(require('os').tmpdir(), `ytmads-putar-${nama}.txt`);
  fs.writeFileSync(tujuan, ['ffconcat version 1.0', baris, `inpoint ${startDetik}`, ...Array(ulang).fill(baris)].join('\n') + '\n');
  return tujuan;
}

function bangunArgumen(opsi = {}) {
  const berkas = opsi.berkas;
  const rtmp = opsi.rtmpUrl;
  const loop = opsi.loop !== false;
  const info = opsi.info || {};
  const audioCopy = ['aac', 'mp3'].includes(String(info.codecAudio || '').toLowerCase());
  const paksaVertikal = opsi.paksaVertikal === true || perluPaksaVertikal(opsi, info);
  const mode = paksaVertikal ? 'encode' : (opsi.mode === 'encode' ? 'encode' : 'copy');

  // ══ KELANCARAN & KERINGANAN (permintaan user: "agar saat tools berjalan
  //    lancar dan ringan") ═════════════════════════════════════════════
  //  Setiap baris di bawah ini punya alasan konkret, bukan tempelan:
  //
  //  -nostdin
  //     ffmpeg tidak menunggu tombol keyboard. Tanpa ini, proses yang
  //     dijalankan dari aplikasi (bukan terminal) bisa BERHENTI menunggu
  //     input di tengah siaran.
  //  -loglevel info + -stats
  //     cukup untuk menampilkan kecepatan & jumlah drop di log siaran,
  //     tidak lebih (debug penuh justru membebani CPU & membanjiri log).
  //  -re
  //     WAJIB untuk siaran: berkas dibaca sesuai kecepatan aslinya. Tanpa
  //     `-re`, ffmpeg mengirim seluruh berkas secepat CPU mampu → YouTube
  //     menerima aliran jauh lebih cepat dari waktu nyata dan menandai
  //     siaran rusak.
  //  -fflags +genpts+igndts+discardcorrupt
  //     memperbaiki timestamp yang cacat/duplikat (umum pada berkas hasil
  //     unduhan) dan membuang paket rusak, bukan berhenti karena paket itu.
  //  -avoid_negative_ts make_zero
  //     menghilangkan timestamp negatif di awal berkas; tanpa ini RTMP
  //     menolak aliran pada beberapa berkas.
  //  -stream_loop -1
  //     mengulang di DALAM satu proses ffmpeg. Jauh lebih ringan dan tanpa
  //     jeda dibanding menjalankan ulang ffmpeg tiap berkas habis (cara
  //     lama membuat YouTube melihat siaran terputus-putus).
  //
  //  ⚠ JANGAN tambahkan '-thread_queue_size' di sini (sebelum '-i').
  //     Opsi itu PINDAH SISI antar versi FFmpeg:
  //       • FFmpeg lama (mis. 4.4 di PC)  → opsi INPUT  → harus SEBELUM -i
  //       • FFmpeg baru (build 2026 di VPS) → opsi OUTPUT → harus SESUDAH -i
  //     Salah tempat = siaran GAGAL TOTAL dengan pesan menyesatkan:
  //       "Option thread_queue_size ... cannot be applied to input url"
  //       "Error parsing options for input file ..."
  //       "Error opening input files: Invalid argument"
  //     Karena tidak ada satu posisi yang benar untuk semua versi, opsi itu
  //     TIDAK dipakai. Fungsinya hanya menyenyapkan peringatan kosmetik
  //     "Thread message queue blocking" — dan itu tidak terjadi di sini
  //     karena '-re' sudah menahan pembacaan berkas pada kecepatan aslinya.
  // ── ACAK MULAI (stabil, continuous loop) ─────────────────────────────
  //  Agar YouTube tidak mendeteksi konten berulang dari detik 0,
  //  setiap kali proses FFmpeg dimulai (awal atau reconnect),
  //  pilih posisi acak. Kemudian gunakan -stream_loop -1 agar
  //  looping terjadi di dalam satu proses → sangat stabil, tanpa jeda.
  let startDetik = 0;
  const durasi = Number(info.durasi || 0);
  const gunakanAcak = loop && durasi > 30;
  if (gunakanAcak) {
    const minStart = 5;   // tidak dari 0
    const maxStart = Math.max(minStart, Math.floor(durasi * 0.9));
    if (maxStart > minStart) {
      startDetik = crypto.randomInt(minStart, maxStart + 1);
    }
  }

  const args = [
    '-nostdin',
    '-loglevel', 'info',
    '-stats',
    '-re',
    '-fflags', '+genpts+igndts+discardcorrupt',
    '-avoid_negative_ts', 'make_zero',
    // Continuous loop di dalam satu proses → sangat stabil.
    // JANGAN gabungkan '-ss' dengan '-stream_loop': mulai putaran ke-2 waktu video
    // mundur/menumpuk dan YouTube menganggap siaran rusak. Mulai acak memakai
    // daftar concat (putaran pertama dari posisi acak, berikutnya utuh).
    ...(startDetik > 0
      ? ['-f', 'concat', '-safe', '0', '-i', daftarPutar(berkas, startDetik, durasi)]
      : ['-stream_loop', loop ? '-1' : '0', '-i', berkas])
  ];

  if (paksaVertikal) {
    // ── 16:9 dipaksa ke vertikal 9:16 ──
    const vert = require('./vertical');
    const gaya = opsi.verticalStyle || 'blur';
    const ukuran = opsi.verticalSize || '1080x1920';
    const v = vert.buildVerticalArgs({
      mode: 'encode',
      verticalStyle: gaya,
      resolution: ukuran,
      info,
      fps: Math.round(Number(info.fps) || 30) || 30,
      videoBitrate: opsi.videoBitrate || '3500k'
    });
    args.push(...v.args);
  } else if (mode === 'copy') {
    // ── JALUR UTAMA: tanpa encode ulang, tanpa ubah apa pun ──
    //  Untuk berkas CBR H.264/AAC (format yang dipakai user) jalur ini
    //  hampir tanpa beban CPU: ffmpeg hanya memindahkan paket apa adanya.
    args.push('-c:v', 'copy');
    if (audioCopy) {
      args.push('-c:a', 'copy');
      // POIN 8 — AAC "mentah" (ADTS, mis. dari .ts/.aac) HARUS dibungkus
      // ulang ke bentuk MP4/FLV memakai aac_adtstoasc. Tanpa ini RTMP/FLV
      // menolak audio dan ffmpeg mati dengan "Malformed AAC bitstream".
      // Untuk sumber MP4/MKV (paling umum) bitstream filter ini tidak perlu
      // dan justru bisa mengganggu, jadi hanya dipakai bila perlu.
      const format = String(info.format || '').toLowerCase();
      if (/mpegts|adts|^aac/.test(format)) args.push('-bsf:a', 'aac_adtstoasc');
    } else if (info.punyaAudio === false) {
      // HANYA di sini audio boleh dibuang: berkasnya memang tidak punya audio.
      args.push('-an');
    } else {
      // POIN 8 — AKAR BUG "siaran tanpa suara": dulu cabang terakhir ini
      //  memakai `-an`, sehingga berkas yang audionya tidak dikenal
      //  (mis. codec tak didukung, atau ffprobe tidak ada sehingga info
      //  kosong) disiarkan TANPA SUARA tanpa peringatan apa pun.
      //  Sekarang audio disandikan ulang ke AAC — video tetap `copy`
      //  sehingga tetap ringan, dan suara dijamin ikut terkirim.
      args.push('-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
    }
  } else {
    // ── CADANGAN: encode ulang TANPA mengubah resolusi/rasio ──
    //  Dipakai hanya kalau berkasnya tidak layak copy (bukan H.264, VFR,
    //  timestamp rusak). Parameter di bawah mengikuti anjuran siaran
    //  YouTube: CBR + keyframe tiap 2 detik + tanpa B-frame (latensi kecil).
    const fps = Math.round(Number(info.fps) || 30) || 30;
    const gop = String(fps * 2);
    args.push(
      '-c:v', 'libx264',
      '-preset', 'veryfast',            // ringan, kualitas cukup untuk siaran
      '-tune', 'zerolatency',           // tanpa buffer tampilan → latensi kecil
      '-profile:v', 'high',
      '-pix_fmt', 'yuv420p',
      '-r', String(fps),
      '-g', gop,                        // keyframe tiap 2 detik
      '-keyint_min', gop,
      '-sc_threshold', '0',             // keyframe tepat terjadwal, bukan saat adegan berubah
      '-bf', '0',                       // tanpa B-frame → latensi & beban lebih kecil
      '-x264-params', 'nal-hrd=cbr:force-cfr=1',  // keluaran benar-benar CBR
      '-b:v', opsi.videoBitrate || '4000k',
      '-minrate', opsi.videoBitrate || '4000k',
      '-maxrate', opsi.videoBitrate || '4000k',
      '-bufsize', '8000k',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2'
    );
  }

  args.push(
    '-f', 'flv',
    // -flvflags no_duration_filesize
    //    FLV siaran tidak punya ukuran berkas akhir; tanpa ini ffmpeg
    //    menahan data di buffer menunggu informasi yang tidak akan datang.
    '-flvflags', 'no_duration_filesize',
    '-max_muxing_queue_size', '4096',
    // -rtmp_live live  ← TAMBAHAN
    //    memberi tahu sisi RTMP bahwa ini siaran langsung, sehingga
    //    buffering pengiriman disetel untuk waktu nyata (bukan VOD).
    '-rtmp_live', 'live',
    rtmp
  );
  return { args, mode, audioCopy, paksaVertikal, startDetik };
}

// ── Siaran YouTube OTOMATIS lewat API (login cukup sekali) ────────────
//  Membuat broadcast + stream lalu mengikatnya, sehingga user tidak perlu
//  menyalin stream key manual. Token diambil dari modul token.js yang
//  memperbarui access token sendiri (access 1 jam, refresh awet).
async function siapkanSiaranOtomatis(channelId, opsi = {}) {
  const tokenMod = require('./token');
  const spintax = require('./spintax');
  let { accessToken } = await tokenMod.tokenAkses(channelId);
  let kredSekarang = null;
  try { kredSekarang = require('./kredensial').kredensialUntukChannel(channelId); } catch (_) {}

  // ── SPINTAX + PERAPI TEKS ─────────────────────────────────────────
  //  Permintaan user: "support spintax untuk judul, deskripsi, tags untuk
  //  di live streaming dan add item". Setiap kali siaran disiapkan, satu
  //  varian dipilih acak — jadi judul tidak pernah sama antar siaran.
  //
  //  POIN 5 — "spintax deskripsi support html tab enter yang rapi":
  //  Setelah spintax disusun, teks DIRAPIKAN lewat `teks.rapikan*()`.
  //  YouTube hanya merender baris baru (\n), BUKAN HTML — jadi "<br>"
  //  yang diketik user akan muncul sebagai teks literal kalau tidak
  //  dikonversi. Tab dan \r\n (Windows) juga dirapikan supaya tidak
  //  menghasilkan baris ganda / indentasi aneh.
  const subMod = require('./subtitle');

  // Judul & deskripsi UTAMA selalu dari field liveJudul / liveDeskripsi
  // (ini yang tampil sebagai judul siaran yang sedang live).
  const judulMentah = spintax.susun(String(opsi.judul || 'Siaran Ytmads Studio'));
  const judul = teks.rapikanJudul(judulMentah || 'Siaran Ytmads Studio');
  const deskripsiMentah = spintax.susun(String(opsi.deskripsi || ''));
  const deskripsi = teks.rapikanDeskripsi(deskripsiMentah);

  // Localizations / subtitle per negara:
  // - Kalau kolom grupSubtitleNegara (subtitleJudul / subtitleDeskripsi) diisi → pakai itu.
  // - Kalau kosong → coba parse blok negara dari judul/deskripsi utama.
  let tracks = [];
  let adaBlokNegara = false;

  if (opsi.subtitleJudul || opsi.subtitleDeskripsi) {
    // Kolom per negara terpisah diisi → itu yang jadi sumber localizations
    const sumberJudulNegara = String(opsi.subtitleJudul || '');
    const sumberDeskNegara = String(opsi.subtitleDeskripsi || '');
    const negara = subMod.susunNegara(sumberJudulNegara, sumberDeskNegara);
    tracks = negara.tracks || [];
    adaBlokNegara = !!negara.adaBlok;
  } else {
    // Kolom per negara kosong → cek apakah judul/deskripsi utama punya blok negara
    const negaraDariUtama = subMod.susunNegara(String(opsi.judul || ''), String(opsi.deskripsi || ''));
    if (negaraDariUtama.adaBlok && negaraDariUtama.tracks && negaraDariUtama.tracks.length) {
      tracks = negaraDariUtama.tracks;
      adaBlokNegara = true;
    } else {
      // Tidak ada blok negara sama sekali → track tunggal + deteksi bahasa
      tracks = [{
        nama: 'Judul & Deskripsi',
        bahasa: subMod.deteksiBahasa(judul + ' ' + deskripsi),
        judul: judul,
        deskripsi: deskripsi
      }];
    }
  }
  opsi._subtitleTracks = tracks;
  opsi._subtitleAdaBlokNegara = adaBlokNegara;

  //  POIN 4 — "tag tidak masuk ke live".
  //  Akar: tag berisi karakter yang DITOLAK YouTube (terutama sisa
  //  kurung kurawal spintax, mis. "{lofi|jazz}") membuat SELURUH daftar
  //  tag ditolak secara DIAM-DIAM oleh API. Sekarang setiap tag
  //  dibersihkan dulu: karakter terlarang dibuang, maks 50 karakter/tag,
  //  total maks 500 karakter, duplikat dibuang.
  const daftarTag = teks.validasiTag(
    (Array.isArray(opsi.tags) ? opsi.tags : String(opsi.tags || '').split(','))
      .map(t => spintax.susun(String(t)))
  );

  //  POIN 1 — kategori tidak sesuai pilihan user.
  //  Akar: nilai dari UI tidak pernah dipakai secara utuh. Dulu
  //  `opsi.kategoriId || '10'` (Music) — dan kategori TIDAK ikut dikirim
  //  saat broadcast dibuat, sehingga YouTube memakai bawaannya sendiri
  //  yaitu 24 (Hiburan). Sekarang divalidasi lewat satu sumber kebenaran
  //  (`kategori.js`) dan BENAR-BENAR dikirim ke API.
  const kategoriId = kategori.kategoriSah(opsi.kategoriId);

  const privasi = opsi.privasi || 'unlisted';

  // Resolusi/framerate CDN "variable" supaya YouTube menerima baik
  // video mendatar (16:9) maupun tegak (9:16) tanpa penolakan.
  const isTegak = String(opsi.orientasi || '').toLowerCase().includes('tegak') ||
    String(opsi.orientasi || '').toLowerCase().includes('vertikal');

  const panggil = async (jalur, metode, isi) => {
    const kred = require('./kredensial');
    const j = await kred.fetchYt(channelId, `https://www.googleapis.com/youtube/v3/${jalur}`, {
      method: metode || 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: isi ? JSON.stringify(isi) : undefined
    });
    try { kredSekarang = kred.kredensialUntukChannel(channelId); } catch (_) {}
    try { accessToken = (await tokenMod.tokenAkses(channelId)).accessToken; } catch (_) {}
    return j;
  };

  // 1) Broadcast (siaran)
  //
  //  POIN 1 & 4 — kategori + tag WAJIB ikut di sini.
  //  `liveBroadcasts.insert` memang sering mengabaikan `tags`, tapi
  //  `categoryId` di sini yang menentukan kategori awal siaran. Tanpa
  //  field ini YouTube memakai bawaannya = 24 (Hiburan), PERSIS gejala
  //  yang dilaporkan user ("pilih People & Blogs tapi jadi Hiburan").
  const snippetSiaran = {
    title: judul.slice(0, 100),
    description: deskripsi.slice(0, 5000),
    categoryId: kategoriId,
    scheduledStartTime: (opsi.scheduledStartTime && !Number.isNaN(Date.parse(opsi.scheduledStartTime))) ? new Date(opsi.scheduledStartTime).toISOString() : new Date().toISOString()
  };
  if (daftarTag.length) snippetSiaran.tags = daftarTag;

  const broadcast = await panggil('liveBroadcasts?part=snippet,status,contentDetails', 'POST', {
    snippet: snippetSiaran,
    status: { privacyStatus: privasi, selfDeclaredMadeForKids: false },
    contentDetails: {
      enableAutoStart: opsi.autoMulai !== false,
      enableAutoStop: opsi.autoStop !== false,
      // WAJIB: tanpa monitorStream, pembaruan metadata via
      // liveBroadcasts.update gagal dengan "enableMonitorStream is required".
      monitorStream: { enableMonitorStream: false },
      latencyPreference: 'normal'
    }
  });

  // 2) Stream (kunci RTMP)
  let stream;
  if (opsi.streamKey) {
    // Pakai stream key yang sudah ada (untuk multi-live)
    // Buat stream baru tapi catat key yang diminta
    stream = await panggil('liveStreams?part=snippet,cdn', 'POST', {
      snippet: { title: `${judul} — kunci`.slice(0, 100) },
      cdn: {
        frameRate: 'variable',
        ingestionType: 'rtmp',
        resolution: 'variable'
      }
    });
    // Override stream key jika user menyediakan
    if (stream.cdn && stream.cdn.ingestionInfo) {
      stream.cdn.ingestionInfo.streamName = opsi.streamKey;
    }
  } else {
    stream = await panggil('liveStreams?part=snippet,cdn', 'POST', {
      snippet: { title: `${judul} — kunci`.slice(0, 100) },
      cdn: {
        frameRate: 'variable',
        ingestionType: 'rtmp',
        resolution: 'variable'
      }
    });
  }

  // 3) Ikat keduanya
  await panggil(
    `liveBroadcasts/bind?part=id,contentDetails&id=${encodeURIComponent(broadcast.id)}&streamId=${encodeURIComponent(stream.id)}`,
    'POST'
  );

  // 4) BARU SEKARANG set metadata lengkap (kategori + tag + judul + deskripsi).
  //
  //  POIN 1 & 4 (AKAR UTAMA) — urutan yang benar.
  //  Dulu `videos.update` dipanggil TEPAT SETELAH insert, yaitu SEBELUM
  //  stream dibuat dan SEBELUM broadcast di-bind. Broadcast yang belum
  //  punya stream terikat belum dianggap video yang siap, sehingga
  //  pembaruan metadata DIABAIKAN — kategori jatuh ke bawaan YouTube (24
  //  Hiburan) dan tag tidak pernah terpasang. Logika web YTmads yang dulu
  //  sukses memakai urutan: insert → stream → bind → update metadata.
  //
  //  Galat TIDAK ditelan lagi: pesannya disimpan dan dilaporkan ke UI/log
  //  supaya kegagalan metadata tidak lagi tidak terlihat.
  //
  //  CATATAN PENTING (poin 2 — "tags belum terisi di live"): pada tahap ini
  //  broadcast biasanya masih berstatus "upcoming"/"live", dan YouTube
  //  MENGABAIKAN `tags` secara diam-diam pada kondisi itu. Jadi hasil di
  //  sini belum bisa dijadikan bukti — karena itulah helper ini membaca
  //  ulang isi video, dan pemasangan tag diulang setelah siaran diakhiri
  //  (lihat hentikanLive → pasangTagKeVod).
  let tagTerpasang = false;
  let galatMetadata = '';
  let tagTerpasangNyata = [];
  let tagDitolak = [];
  try {
    const m = await terapkanMetadataVideo(channelId, broadcast.id, {
      judul, deskripsi, tags: daftarTag, kategoriId,
      tracks: opsi._subtitleTracks || [],
      bahasaUtama: (opsi._subtitleTracks && opsi._subtitleTracks[0] && opsi._subtitleTracks[0].bahasa) || 'id',
      madeWithAI: !!opsi.madeWithAI
    });
    tagTerpasang = m.ok;
    galatMetadata = m.galat || '';
    tagTerpasangNyata = m.tagTerpasang || [];
    tagDitolak = m.tagDitolak || [];
    if (m.galat) console.log('[Live] Metadata siaran tidak terpasang: ' + m.galat);
    else if (tagDitolak.length) {
      console.log('[Live] Tag belum tersimpan (siaran masih berjalan) — akan dipasang lagi saat siaran diakhiri: ' + tagDitolak.join(', '));
    }
  } catch (e) {
    galatMetadata = e.message;
    console.log('[Live] Metadata siaran tidak terpasang: ' + e.message);
  }

  // 5) THUMBNAIL (poin 2) — pasang sampul kalau user memilih mode.
  //
  //  Dikerjakan SETELAH broadcast di-bind supaya video sudah sah di sisi
  //  YouTube. Sumber bisa: berkas PC, folder PC (acak), berkas GDrive,
  //  atau folder GDrive (acak) — lihat src/main/thumb.js.
  //
  //  Sampul GAGAL tidak boleh membatalkan siaran: kalau kanal belum
  //  terverifikasi atau izin kurang, siaran tetap jalan dan alasannya
  //  dilaporkan ke UI.
  let hasilThumb = null;
  if (opsi.thumbnail && opsi.thumbnail.mode) {
    const thumb = require('./thumb');
    const opsiThumb = {
      mode: opsi.thumbnail.mode,
      berkas: opsi.thumbnail.berkas,
      folder: opsi.thumbnail.folder,
      tautan: opsi.thumbnail.tautan,
      onProgres: opsi.onProgres
    };
    // Coba beberapa kali karena YouTube kadang belum siap menerima thumbnail
    // untuk video yang baru dibuat (upcoming). Delay bertahap.
    for (let coba = 0; coba < 3; coba++) {
      try {
        if (coba > 0) {
          const jeda = 3000 + coba * 2000; // 5s, 7s
          await new Promise(r => setTimeout(r, jeda));
        }
        // Pada retry, pakai berkas yang sudah dipilih agar mode folder/acak tidak berubah.
        if (hasilThumb && hasilThumb.jalurTerpilih) {
          opsiThumb._pathTerpilih = hasilThumb.jalurTerpilih;
        }
        hasilThumb = await thumb.pasangThumbnail(channelId, broadcast.id, opsiThumb);
        console.log('[Live] Thumbnail coba ' + (coba+1) + ': ' + (hasilThumb.terpasang ? 'terpasang' : 'GAGAL — ' + hasilThumb.alasan));
        if (hasilThumb.terpasang) break;
        // Jangan retry untuk error permanen (izin, verifikasi, format, ukuran).
        const msg = String(hasilThumb.alasan || '');
        if (galatThumbPermanen(msg)) break;
      } catch (e) {
        hasilThumb = { ok: false, terpasang: false, alasan: e.message, nama: '', asal: '', ukuran: 0 };
        console.log('[Live] Thumbnail galat coba ' + (coba+1) + ': ' + e.message);
      }
    }
  }

  const info = (stream.cdn && stream.cdn.ingestionInfo) || {};
  if (!info.ingestionAddress || !info.streamName) {
    throw new Error('YouTube tidak mengembalikan alamat RTMP / stream key');
  }

  return {
    broadcastId: broadcast.id,
    streamId: stream.id,
    rtmpUrl: `${info.ingestionAddress}/${info.streamName}`,
    alamatIngest: info.ingestionAddress,
    streamKey: info.streamName,
    resolusiCdn: (stream.cdn && stream.cdn.resolution) || 'variable',
    fpsCdn: (stream.cdn && stream.cdn.frameRate) || 'variable',
    orientasi: isTegak ? 'tegak' : 'mendatar',
    autoMulai: opsi.autoMulai !== false,
    autoStop: opsi.autoStop !== false,
    privasi,
    // Hasil spintax yang benar-benar dipakai siaran ini (ditampilkan di log/UI)
    judulDipakai: judul,
    deskripsiDipakai: deskripsi,
    subtitleTracks: opsi._subtitleTracks || [],
    tagsDipakai: daftarTag,
    tagTerpasang,
    // Bukti dari baca-ulang videos.list (bukan sekadar status 200)
    tagTerpasangNyata,
    tagDitolak,
    galatMetadata,
    kategoriId,
    kategoriNama: kategori.namaKategori(kategoriId),
    thumbnail: hasilThumb,
    watchUrl: `https://www.youtube.com/watch?v=${broadcast.id}`
  };
}

// ── Terapkan metadata video (kategori + tag) + BACA ULANG sebagai bukti ──
//
//  POIN 2 (laporan user: "untuk tags belum terisi di live") — AKAR SEBENARNYA.
//
//  `videos.update` memang SATU-SATUNYA jalur yang menerima `snippet.tags`,
//  TETAPI YouTube mengabaikannya secara DIAM-DIAM selama broadcast masih
//  berstatus live/upcoming. Tidak ada galat, HTTP 200, tapi tag tidak
//  tersimpan. Karena itu satu panggilan saja tidak cukup untuk membuktikan
//  apa pun:
//
//    1) panggil videos.update
//    2) BACA ULANG lewat videos.list — jangan percaya status 200
//    3) laporkan tag mana yang BENAR-BENAR tersimpan vs ditolak
//
//  Dipanggil dua kali: sekali setelah bind (siapa tahu langsung diterima)
//  dan sekali lagi setelah siaran diakhiri — pada saat itulah tag
//  benar-benar bisa tersimpan ke VOD. Lihat hentikanLive().
async function terapkanMetadataVideo(channelId, videoId, meta = {}) {
  const tagDiminta = Array.isArray(meta.tags) ? meta.tags.filter(Boolean) : [];
  const hasil = {
    ok: false, dipanggil: false,
    tagDiminta, tagTerpasang: [], tagDitolak: [],
    kategoriId: String(meta.kategoriId || ''), kategoriDibaca: '',
    dibacaUlang: false, galat: ''
  };
  if (!channelId || !videoId) { hasil.galat = 'channelId/videoId kosong'; return hasil; }

  const kred = require('./kredensial');

  // videos.update MENIMPA snippet, bukan menambal — jadi kirim field utuh.
  // PENTING: update part=snippet SAJA menghapus localizations yang sudah ada.
  // Judul/deskripsi per bahasa harus ikut di PUT yang sama.
  const snippet = {
    title: String(meta.judul || '').slice(0, 100),
    description: String(meta.deskripsi || '').slice(0, 5000),
    tags: tagDiminta
  };
  if (meta.kategoriId) snippet.categoryId = String(meta.kategoriId);

  let localizations;
  let bahasaUtama = '';
  try {
    const sub = require('./subtitle');
    // Deteksi bahasa dari judul (dan deskripsi) — mengikuti teks utama
    const teksUtama = String(meta.judul || '') + ' ' + String(meta.deskripsi || '');
    const deteksi = sub.deteksiBahasa(teksUtama);
    bahasaUtama = sub.normalisasiKodeLokalizasi(deteksi || meta.bahasaUtama || 'en');
    snippet.defaultLanguage = bahasaUtama;
    snippet.defaultAudioLanguage = bahasaUtama;

    const tracks = Array.isArray(meta.tracks) ? meta.tracks : [];
    if (tracks.length) {
      const p = sub.petaLokalizasi(tracks, bahasaUtama);
      if (p && p.peta && Object.keys(p.peta).length) localizations = p.peta;
      hasil.lokalisasiKode = p && p.dipakai ? p.dipakai.map(x => x.kode) : [];
      hasil.lokalisasiDilewati = (p && p.dilewati) || [];
    }
  } catch (e) {
    hasil.galatLokalisasi = e.message;
  }

  try {
    // 1) videos.update (403 → rolling kredensial)
    let part = localizations ? 'snippet,localizations' : 'snippet';
    if (meta.madeWithAI !== undefined) part += ',status';
    const body = { id: videoId, snippet };
    if (localizations) body.localizations = localizations;
    if (meta.madeWithAI !== undefined) body.status = { containsSyntheticMedia: !!meta.madeWithAI };
    await kred.fetchYt(channelId, 'https://www.googleapis.com/youtube/v3/videos?part=' + part, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    hasil.dipanggil = true;

    // 2) BACA ULANG — bukti nyata, bukan asumsi dari status 200
    const tokenMod = require('./token');
    const { accessToken } = await tokenMod.tokenAkses(channelId);
    const rg = await fetch(
      `https://www.googleapis.com/youtube/v3/videos?part=snippet,localizations&id=${encodeURIComponent(videoId)}`,
      { headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' } }
    );
    try { kred.catat(channelId, 'videos.list'); } catch (_) {}
    if (rg.ok) {
      const jg = await rg.json().catch(() => ({}));
      const it = jg.items && jg.items[0];
      hasil.dibacaUlang = true;
      const ada = (it && it.snippet && it.snippet.tags) || [];
      hasil.tagTerpasang = ada;
      hasil.tagDitolak = tagDiminta.filter(t => !ada.includes(t));
      if (it && it.snippet && it.snippet.categoryId) hasil.kategoriDibaca = String(it.snippet.categoryId);
      if (localizations) {
        const sub = require('./subtitle');
        const bukti = sub.kolomLengkap((it && it.localizations) || {}, localizations);
        hasil.lokalisasiTersimpan = bukti.ok;
        hasil.lokalisasiKurang = bukti.kurang;
        if (!bukti.ok) hasil.galatLokalisasi = 'YouTube tidak menyimpan kolom: ' + bukti.kurang.join(', ');
      }
    }

    // ok = tag yang diminta tersimpan, dan kolom terjemahan ikut kembali
    const tagOk = tagDiminta.length ? hasil.tagDitolak.length === 0 : true;
    const lokOk = localizations ? hasil.lokalisasiTersimpan === true : true;
    hasil.ok = tagOk && lokOk;
    return hasil;
  } catch (e) {
    hasil.galat = e.message;
    return hasil;
  }
}

// ── Akhiri siaran di sisi YouTube (kalau dibuat otomatis) ─────────────
//  HEMAT: liveBroadcasts.transition = 50 unit. Beberapa jalur (stop manual,
//  durasi habis, FFmpeg putus, gagal mulai) bisa memanggil fungsi ini untuk
//  broadcast yang sama. Panggilan kedua dan seterusnya memakai hasil yang sama
//  dan TIDAK mengirim request lagi. Transisi "redundant" (sudah complete) dianggap
//  sukses, bukan galat.
const akhiriBroadcast = new Map();   // broadcastId -> Promise<{ok, ...}>

async function akhiriSiaran(channelId, broadcastId) {
  if (!channelId || !broadcastId) return { ok: false, alasan: 'tidak ada broadcast otomatis' };
  const lama = akhiriBroadcast.get(broadcastId);
  if (lama) return lama;
  const kerja = (async () => {
    try {
      await require('./kredensial').fetchYt(
        channelId,
        `https://www.googleapis.com/youtube/v3/liveBroadcasts/transition?part=id,status&broadcastStatus=complete&id=${encodeURIComponent(broadcastId)}`,
        { method: 'POST' }
      );
      return { ok: true };
    } catch (e) {
      const teksGalat = String(e.message || '') + ' ' + String((e.body && e.body.error && e.body.error.errors && e.body.error.errors[0] && e.body.error.errors[0].reason) || '');
      if (/redundantTransition|already.*complete|Invalid transition.*complete/i.test(teksGalat)) {
        return { ok: true, sudah: true };
      }
      akhiriBroadcast.delete(broadcastId);   // gagal sungguhan → boleh dicoba lagi nanti
      return { ok: false, alasan: e.message };
    }
  })();
  akhiriBroadcast.set(broadcastId, kerja);
  // Jaga memori: hanya simpan ratusan id terakhir.
  if (akhiriBroadcast.size > 300) {
    for (const k of akhiriBroadcast.keys()) { akhiriBroadcast.delete(k); if (akhiriBroadcast.size <= 200) break; }
  }
  return kerja;
}


// ── Paksa broadcast menjadi LIVE (bukan hanya upcoming/event) ────────
//  Setelah FFmpeg mulai mengirim data, YouTube kadang tidak otomatis
//  mengubah status menjadi live meskipun enableAutoStart=true.
//  Fungsi ini menunggu stream aktif lalu memanggil transition ke "live".
async function pastikanBroadcastLive(channelId, broadcastId, streamId, idSiaran) {
  if (!channelId || !broadcastId) return { ok: false, alasan: 'data tidak lengkap' };
  const kred = require('./kredensial');
  const catatLokal = (pesan, level = 'info') => {
    if (idSiaran) catat(idSiaran, pesan, level);
  };
  const masihPerlu = () => {
    if (!idSiaran) return true;
    const s = siaran.get(idSiaran);
    return !!s && STATUS_AKTIF.includes(s.status);
  };
  try {
    // Tunggu sebentar agar stream mulai diterima
    await new Promise(r => setTimeout(r, 8000));
    let percobaan = 0;
    const maks = 8;
    while (percobaan < maks) {
      if (!masihPerlu()) return { ok: false, alasan: 'siaran sudah berhenti' };
      percobaan++;
      try {
        // HEMAT (liveBroadcasts.transition = 50 unit): dengan enableAutoStart
        // YouTube biasanya menjadikan siaran LIVE sendiri begitu stream aktif.
        // Cek dulu status siaran (liveBroadcasts.list = 1 unit) dan hanya kirim
        // transition kalau memang belum live. Dulu transition dikirim buta lalu
        // ditolak "redundant" dan tetap memakan kuota.
        const rBc = await kred.fetchYt(
          channelId,
          `https://www.googleapis.com/youtube/v3/liveBroadcasts?part=status&id=${encodeURIComponent(broadcastId)}`,
          { method: 'GET' }
        );
        const hidup = (rBc.items && rBc.items[0] && rBc.items[0].status && rBc.items[0].status.lifeCycleStatus) || '';
        if (hidup === 'live' || hidup === 'liveStarting') {
          catatLokal(`Broadcast sudah live otomatis (status: ${hidup}) — tidak perlu transition`, 'sukses');
          return { ok: true, status: hidup, otomatis: true };
        }
        if (hidup === 'complete' || hidup === 'revoked') {
          return { ok: false, alasan: 'broadcast sudah ' + hidup };
        }

        // Cek status stream (liveStreams.list = 1 unit)
        const rStream = await kred.fetchYt(
          channelId,
          `https://www.googleapis.com/youtube/v3/liveStreams?part=status&id=${encodeURIComponent(streamId || '')}`,
          { method: 'GET' }
        );
        const streamStatus = (rStream.items && rStream.items[0] && rStream.items[0].status && rStream.items[0].status.streamStatus) || '';
        catatLokal(`Cek stream status: ${streamStatus || 'tidak diketahui'}, broadcast ${hidup || '?'} (coba ${percobaan})`, 'info');

        if (streamStatus === 'active' || !streamId) {
          // Transition ke live (50 unit) — hanya sekali, saat benar-benar perlu
          try {
            const rTrans = await kred.fetchYt(
              channelId,
              `https://www.googleapis.com/youtube/v3/liveBroadcasts/transition?part=id,status&broadcastStatus=live&id=${encodeURIComponent(broadcastId)}`,
              { method: 'POST' }
            );
            const life = (rTrans.status && rTrans.status.lifeCycleStatus) || '';
            catatLokal(`Broadcast berhasil di-livekan (status: ${life || 'live'})`, 'sukses');
            return { ok: true, status: life };
          } catch (et) {
            // Sudah live (balapan dengan auto-start) → sukses, bukan galat.
            if (/redundantTransition|already|Invalid transition/i.test(String(et.message || '') + JSON.stringify(et.body || {}))) {
              catatLokal('Broadcast ternyata sudah live (auto-start YouTube)', 'sukses');
              return { ok: true, status: 'live', otomatis: true };
            }
            throw et;
          }
        }
      } catch (e) {
        catatLokal(`Percobaan livekan gagal: ${e.message}`, 'peringatan');
        // Kuota habis / rate limit: mengulang hanya memperparah.
        if (/quota|userRequestsExceedRateLimit|rate limit/i.test(String(e.message || ''))) {
          return { ok: false, alasan: e.message };
        }
      }
      await new Promise(r => setTimeout(r, 5000));
    }
    catatLokal('Gagal memaksa status live setelah beberapa percobaan — mungkin sudah live otomatis', 'peringatan');
    return { ok: false, alasan: 'timeout' };
  } catch (e) {
    return { ok: false, alasan: e.message };
  }
}

// ── Catat ke log aplikasi + DB ────────────────────────────────────────
function catat(id, pesan, level = 'info', detail = '') {
  const s = siaran.get(id);
  const judul = s ? s.judul : id;
  const fn = level === 'error' ? logbuf.galat : level === 'peringatan' ? logbuf.ingat : level === 'sukses' ? logbuf.sukses : logbuf.info;
  fn('live', `[${judul}] ${pesan}`, detail);
  if (s) {
    s.riwayat.push({ waktu: new Date().toISOString(), level, pesan });
    if (s.riwayat.length > 300) s.riwayat.splice(0, s.riwayat.length - 300);
  }
}

// ── POIN 7: BERSIHKAN BROADCAST MENGGANTUNG DI YOUTUBE ────────────────
//
//  AKAR BUG yang dilaporkan user: "saya test mulai live 1 tapi upcoming-nya
//  banyak". Sebabnya: setiap kali "Mulai Siaran" ditekan, aplikasi MEMBUAT
//  broadcast baru lewat API. Kalau percobaan sebelumnya gagal (berkas salah,
//  ffmpeg mati, app ditutup), broadcast lama itu DIBIARKAN dan tetap
//  menggantung sebagai "upcoming" di YouTube — makin sering dicoba, makin
//  banyak tumpukannya.
//
//  Fungsi ini menutup (transition → complete) semua broadcast berstatus
//  "upcoming" milik channel ini yang BUKAN milik siaran yang sedang jalan,
//  supaya daftar di YouTube Studio tetap bersih.
//
//  Pengaman yang dipakai supaya TIDAK salah menutup siaran yang benar:
//   • broadcast yang dijadwalkan < 2 menit lalu dibiarkan (milik start ini);
//   • broadcast yang sudah benar-benar live/starting TIDAK disentuh;
//   • semua galat ditelan (hanya dicatat) — pembersihan tidak boleh
//     menggagalkan siaran yang sedang disiapkan.
async function bersihkanBroadcastMenggantung(channelId, opsi = {}) {
  // Broadcast milik siaran yang sedang berjalan/disiapkan di proses ini (mis. live abadi
  // yang masih menyiapkan aset >2 menit) TIDAK boleh ikut ditutup.
  const kecuali = new Set([opsi.kecualiId, ...(Array.isArray(opsi.kecuali) ? opsi.kecuali : [])].filter(Boolean));
  const hasil = { ok: false, ditutup: 0, diperiksa: 0, alasan: '' };
  if (!channelId) { hasil.alasan = 'channelId kosong'; return hasil; }
  try {
    const tokenMod = require('./token');
    const { accessToken } = await tokenMod.tokenAkses(channelId);
    const r = await fetch(
      'https://www.googleapis.com/youtube/v3/liveBroadcasts?part=id,status,snippet' +
      '&broadcastStatus=upcoming&broadcastType=all&mine=true&maxResults=50',
      { headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' } }
    );
    try { require('./kredensial').catat(channelId, 'liveBroadcasts.list'); } catch (_) {}
    if (!r.ok) { hasil.alasan = 'YouTube API ' + r.status; return hasil; }
    const j = await r.json().catch(() => ({}));
    const items = j.items || [];
    hasil.diperiksa = items.length;
    const batasAman = Date.now() - 120000;   // 2 menit
    for (const it of items) {
      if (kecuali.has(it.id)) continue;
      const lc = (it.status && it.status.lifeCycleStatus) || '';
      // Jangan pernah menutup siaran yang benar-benar sedang berjalan.
      if (['live', 'liveStarting', 'testStarting', 'testing'].includes(lc)) continue;
      const mulai = Date.parse((it.snippet && it.snippet.scheduledStartTime) || '') || 0;
      if (mulai && mulai > batasAman) continue;   // milik start yang baru saja
      try {
        const t = await fetch(
          'https://www.googleapis.com/youtube/v3/liveBroadcasts/transition' +
          `?part=id,status&broadcastStatus=complete&id=${encodeURIComponent(it.id)}`,
          { method: 'POST', headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' } }
        );
        try { require('./kredensial').catat(channelId, 'liveBroadcasts.transition'); } catch (_) {}
        if (t.ok) hasil.ditutup++;
      } catch (_) {}
    }
    hasil.ok = true;
    return hasil;
  } catch (e) {
    hasil.alasan = e.message;
    return hasil;
  }
}

// ── POIN 4: HITUNG DURASI (tetap atau ACAK dalam rentang) ─────────────
//
//  Permintaan user: "tambahkan fitur random end live misal saya mau durasi
//  live 1 jam jadi berhentinya gak pas 1 jam jadi misal nanti saya buat
//  range antara 60 - 70 menit nah nanti end live antara itu dan random
//  agar kelihatan manusiawi".
//
//  Aturan:
//   • min = 0 → tanpa batas (tanpa stop otomatis).
//   • min == max → durasi tetap (stop pas di menit itu).
//   • min < max  → durasi dipilih ACAK di antara keduanya (bulat, inklusif),
//     jadi jam berhentinya tidak pernah persis sama tiap siaran.
//  Angka yang benar-benar dipakai selalu dicatat ke log supaya bisa dicek.
// Menit terakhir yang kena undian, per channel + rentang.
// Dipakai supaya siaran berikutnya tidak mentok di angka yang sama (mis. selalu 7).
const terakhirDurasiDetik = new Map();

function acakInt(min, maxInklusif) {
  if (maxInklusif <= min) return min;
  return crypto.randomInt(min, maxInklusif + 1);
}

function labelDurasi(totalDetik) {
  const t = Math.max(0, Math.floor(Number(totalDetik) || 0));
  const m = Math.floor(t / 60);
  const d = t % 60;
  return d ? `${m} menit ${d} detik` : `${m} menit`;
}

function hitungDurasi(opsi = {}) {
  const angka = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(1440, Math.round(n))) : 0;
  };
  let min = angka(opsi.durasiMin);
  let max = angka(opsi.durasiMax);
  // Kompatibilitas: `durasiMenit` lama = durasi tetap.
  if (!min && !max) {
    const tetap = angka(opsi.durasiMenit);
    return { menit: tetap, detik: 0, totalDetik: tetap * 60, min: tetap, max: tetap, acak: false };
  }
  if (!min) min = max;            // hanya maks diisi → anggap tetap
  if (!max || max < min) max = min;   // maks kosong/terbalik → tetap di min

  if (min === max) return { menit: min, detik: 0, totalDetik: min * 60, min, max, acak: false };

  // Menit diundi merata dulu (5–10 bisa 5, 6, 7, 8, 9, atau 10),
  // lalu detiknya diundi sendiri. Bukan cuma menit bulat, dan tidak menumpuk di tengah.
  const kunci = `${opsi.channelId || opsi.jadwalId || 'umum'}|${min}-${max}`;
  const sebelumnya = terakhirDurasiDetik.get(kunci);
  let menit = acakInt(min, max);
  for (let i = 0; i < 12 && sebelumnya != null && menit === Math.floor(sebelumnya / 60) && max > min; i++) {
    menit = acakInt(min, max);
  }
  // Di batas atas, detik = 0 supaya tidak lewat dari menit maksimum.
  const detik = menit === max ? 0 : acakInt(0, 59);
  const total = menit * 60 + detik;
  terakhirDurasiDetik.set(kunci, total);
  return {
    menit: Math.floor(total / 60),
    detik: total % 60,
    totalDetik: total,
    min, max,
    acak: true
  };
}

// ── Mulai siaran ──────────────────────────────────────────────────────
async function mulaiLive(opsi = {}) {
  if (!ffmpegAda()) {
    throw new Error('FFmpeg tidak ditemukan. Letakkan ffmpeg.exe & ffprobe.exe di folder aplikasi' +
      (akarFFmpeg ? `: ${akarFFmpeg}` : ' (se-folder dengan peluncur MULAI-YTMADS.bat)'));
  }

  // ── POIN 7 — PENGAMAN ANTI-SIARAN-GANDA ──────────────────────────────
  // Izinkan beberapa live bersamaan (maks 5) untuk Opsi 3.
  // User melaporkan stream key memungkinkan multi-live.
  if (opsi.channelId) {
    if (sedangSiapkan.has(opsi.channelId)) {
      // Tunggu sebentar, jangan langsung tolak
      await new Promise(r => setTimeout(r, 2000));
    }
    // Live abadi (Opsi 4) tidak dihitung ke batas 5, supaya kapasitas jadwal tetap utuh.
    const aktifSekarang = daftarLive({ channelId: opsi.channelId, aktif: true }).filter(x => !x.abadi);
    // Satu channel hanya boleh punya SATU live abadi. Pengaman terakhir kalau penjaga
    // sempat memanggil dua kali (mis. simpan setelan + putaran penjadwal bersamaan).
    if (opsi.abadi && daftarLive({ channelId: opsi.channelId, aktif: true }).some(x => x.abadi)) {
      throw new Error('Channel ini sudah punya live abadi yang berjalan.');
    }
    if (!opsi.abadi && aktifSekarang.length >= 5) {
      throw new Error(`Channel ini sudah punya ${aktifSekarang.length} siaran aktif (maks 5).`);
    }
    sedangSiapkan.add(opsi.channelId);
  }

  const id = 'L' + Date.now().toString(36) + (++nomor);
  const judul = opsi.judul || opsi.namaChannel || 'Siaran';

  // ── Nama channel WAJIB terisi ────────────────────────────────────────
  //  Dulu UI tidak mengirim `namaChannel` dan backend tidak mencarinya,
  //  jadi kartu Siaran Aktif hanya menampilkan judul tanpa nama channel.
  //  Sekarang: kalau tidak dikirim, ambil dari database.
  let namaChannel = opsi.namaChannel || '';
  if (!namaChannel && opsi.channelId) {
    try {
      const rs = db.getDB().exec('SELECT name FROM channels WHERE id = ? LIMIT 1', [opsi.channelId]);
      if (rs.length && rs[0].values.length) namaChannel = rs[0].values[0][0] || '';
    } catch (_) {}
  }

  // POIN 4 — durasi rencana (tetap atau acak dalam rentang min–max).
  const durasi = hitungDurasi(opsi);

  const rekam = {
    id, judul,
    channelId: opsi.channelId || '',
    namaChannel,
    kategoriId: kategori.kategoriSah(opsi.kategoriId),
    // Durasi terbatas (menit) → stop otomatis. 0 = tanpa batas.
    // POIN 4 — kalau durasiMin < durasiMax, angkanya dipilih ACAK di rentang
    // itu (random end live) supaya jam berhentinya tidak persis sama terus.
    durasiMenit: durasi.menit,
    durasiDetikSisa: durasi.detik || 0,
    durasiTotalDetik: durasi.totalDetik || (durasi.menit * 60),
    durasiMin: durasi.min,
    durasiMax: durasi.max,
    durasiAcak: durasi.acak,
    batasTimer: null,
    mulaiMs: Date.now(),
    selesai: '',
    profil: opsi.profil || '',
    sumber: opsi.sumber || '',
    modeDiminta: opsi.mode === 'encode' ? 'encode' : 'copy',
    modeDipakai: null,
    orientasiDiminta: opsi.orientasi || '',
    verticalStyle: opsi.verticalStyle || 'blur',
    paksaVertikal: false,
    // POIN 5 — auto subtitle: judul & deskripsi / template negara
    autoSubtitle: !!opsi.autoSubtitle,
    perpanjangPenonton: !!opsi.perpanjangPenonton,
    subtitleJudul: String(opsi.subtitleJudul || ''),
    subtitleDeskripsi: String(opsi.subtitleDeskripsi || ''),
    subtitleBerkas: '', subtitleTrackId: '', subtitleTracksDipakai: [],
    localizationTerpasang: false,
    localizationCoba: 0,
    localizationPut: 0,
    localizationStopKuota: false,
    localizationJalan: false,
    localizationTimer: null,
    rtmpUrl: opsi.rtmpUrl || '',
    berkas: null, info: null,
    status: 'menyiapkan',
    abadi: !!opsi.abadi,   // live abadi (Opsi 4): dijaga terus oleh penjadwal
    mulai: new Date().toISOString(),
    proses: null,
    fps: 0, bitrate: '', speed: '', waktuProses: '',
    frame: 0, dropFrame: 0,
    putus: 0, maksPutus: Number(opsi.maksPutus || 5),
    autoUlang: opsi.autoUlang !== false,
    stderr: '', riwayat: [], galat: ''
  };
  siaran.set(id, rekam);
  catat(id, 'Menyiapkan siaran…', 'info');

  try {
    // 1) Siapkan berkas sumber (unduh kalau tautan)
    let berkas;
    if (opsi.berkas) {
      berkas = path.resolve(opsi.berkas);
      if (!fs.existsSync(berkas)) throw new Error('Berkas tidak ditemukan: ' + berkas);
      catat(id, 'Aset dari PC: ' + path.basename(berkas));
    } else if (opsi.sumber) {
      catat(id, 'Menyiapkan aset dari: ' + opsi.sumber.slice(0, 90));
      const hasil = await gdrive.siapkanSumber(opsi.sumber, {
        pakaiCache: opsi.pakaiCache !== false,
        onProgres: (persen, sudah, total) => {
          rekam.unduhPersen = persen;
          if (persen % 10 === 0) catat(id, `Mengunduh aset ${persen}% (${Math.round(sudah / 1048576)}/${Math.round(total / 1048576)} MB)`);
        }
      });
      berkas = hasil.path;
      catat(id, `Aset siap: ${hasil.nama} (${Math.round(hasil.ukuran / 1048576)} MB)` +
        (hasil.dariCache ? ' — dari cache' : ''), 'sukses');
    } else {
      throw new Error('Sumber aset belum diisi (berkas PC atau tautan Google Drive)');
    }
    rekam.berkas = berkas;
    rekam.namaBerkas = path.basename(berkas);

    // 2) Periksa kelayakan copy
    const info = await periksaSumber(berkas);
    rekam.info = info;
    if (info.peringatan && info.peringatan.length) {
      catat(id, 'Catatan sumber: ' + info.peringatan.join(' | '), 'peringatan');
    }
    catat(id, `Sumber: ${info.resolusi || '?'} ${info.orientasi} • ${info.codecVideo} • ${info.fps || '?'} fps` +
      (info.keyframeDetik ? ` • keyframe tiap ${info.keyframeDetik}s` : '') +
      (info.bitrateMbps ? ` • ${info.bitrateMbps} Mbps` : '') +
      (info.durasiJam ? ` • ${info.durasiJam} jam` : ''));

    // 3) Tentukan mode + paksa vertikal bila sumber 16:9 tapi target 9:16
    let mode = rekam.modeDiminta;
    const mauOriginal = opsiOriginal(opsi.orientasi);
    const mauVertikal = opsiMauVertikal(opsi.orientasi);
    const sudahVertikal = sumberSudahVertikal(info);
    // Original: jangan pernah paksa ubah rasio/resolusi
    const paksaVertikal = !mauOriginal && mauVertikal && !sudahVertikal;
    rekam.paksaVertikal = paksaVertikal;
    if (mauOriginal) {
      catat(id, `Orientasi original — video dilewatkan apa adanya (${info.resolusi || info.orientasi || '?'}), tidak diubah`, 'sukses');
    } else if (paksaVertikal) {
      mode = 'encode';
      catat(id, `Sumber ${info.resolusi || info.orientasi || '16:9'} dipaksa ke vertikal 1080x1920 (gaya ${rekam.verticalStyle || 'blur'}) supaya bisa live 9:16`, 'peringatan');
    } else if (mauVertikal && sudahVertikal) {
      catat(id, `Sumber sudah vertikal (${info.resolusi || info.orientasi}) — dijalankan apa adanya sesuai jadwal`, 'sukses');
    }
    if (!paksaVertikal && mode === 'copy' && !info.bisaCopy) {
      mode = 'encode';
      catat(id, 'Tidak layak copy → dialihkan ke encode ulang (resolusi TIDAK diubah)', 'peringatan', info.alasan);
    } else if (!paksaVertikal && mode === 'copy') {
      catat(id, 'Mode COPY aktif — video dilewatkan apa adanya (tanpa encode, sangat ringan)', 'sukses');
    } else if (!paksaVertikal) {
      catat(id, 'Mode encode ulang (resolusi dipertahankan sesuai berkas sumber)');
    }
    rekam.modeDipakai = mode;

    // 4) RTMP tujuan
    //    Kalau tidak diisi tapi channel punya token OAuth → buat siaran
    //    OTOMATIS (login cukup sekali, token diperbarui sendiri).
    if (!rekam.rtmpUrl) {
      if (!opsi.channelId) throw new Error('RTMP/stream key belum diisi, dan channel belum dipilih untuk siaran otomatis');

      // ── POIN 7: bersihkan broadcast "upcoming" sisa percobaan sebelumnya ──
      //  Dilakukan SEBELUM broadcast baru dibuat, supaya di YouTube Studio
      //  tidak menumpuk siaran "upcoming" yang tidak pernah dipakai.
      try {
        const bersih = await bersihkanBroadcastMenggantung(opsi.channelId, {
          kecuali: Array.from(siaran.values()).map(x => x.broadcastId).filter(Boolean)
        });
        if (bersih.ditutup) {
          catat(id, `${bersih.ditutup} broadcast "upcoming" sisa percobaan lama ditutup di YouTube (dari ${bersih.diperiksa} diperiksa)`, 'peringatan');
        } else if (bersih.alasan) {
          catat(id, 'Pembersihan broadcast lama dilewati: ' + bersih.alasan, 'info');
        }
      } catch (_) {}

      let br;
      if (opsi.existingBroadcast && opsi.existingBroadcast.broadcastId && opsi.existingBroadcast.rtmpUrl) {
        catat(id, 'Memakai event YouTube yang sudah dibuat sebelumnya: ' + opsi.existingBroadcast.broadcastId);
        br = {
          rtmpUrl: opsi.existingBroadcast.rtmpUrl,
          broadcastId: opsi.existingBroadcast.broadcastId,
          streamId: opsi.existingBroadcast.streamId || '',
          judulDipakai: opsi.judul || rekam.judul,
          deskripsiDipakai: opsi.deskripsi || '',
          tagsDipakai: opsi.tags || [],
          subtitleTracks: []
        };
        // Gambar event sudah dipasang & cocok dengan setelan channel terbaru → pakai saja,
        // tanpa thumbnails.set lagi (hemat 50 unit). Tetap ada satu pemasangan setelah LIVE.
        const evT = opsi.existingBroadcast.thumb;
        if (opsi.thumbnailSudahTerpasang && evT && evT.terpasang) {
          br.thumbnail = { ok: true, terpasang: true, nama: evT.nama, asal: 'sudah terpasang di event', dariEvent: true, jalurTerpilih: evT.jalurTerpilih, ukuran: 0, videoId: br.broadcastId };
          catat(id, `Thumbnail event sudah sesuai setelan (${evT.nama}) — tidak dipasang ulang`, 'info');
        } else
        // Paksa pasang ulang thumbnail sesuai setelan saat siaran benar-benar dimulai.
        // Event yang dibuat lebih awal sering kali thumbnail-nya tidak menempel di YouTube.
        if (opsi.thumbnail && opsi.thumbnail.mode && br.broadcastId) {
          try {
            const thumb = require('./thumb');
            // Untuk folder/GDrive, pilih gambar baru saat mulai live
            const opsiThumb = { ...opsi.thumbnail };
            if (opsiThumb.mode === 'folder' || opsiThumb.mode === 'gdrive-folder') {
              delete opsiThumb._pathTerpilih; // biarkan pilih ulang
            }
            const hasilThumb = await thumb.pasangThumbnail(opsi.channelId, br.broadcastId, opsiThumb);
            br.thumbnail = hasilThumb;
            catat(id, hasilThumb.terpasang
              ? `Thumbnail dipasang ulang saat mulai: ${hasilThumb.nama}`
              : `Thumbnail gagal dipasang ulang: ${hasilThumb.alasan}`, hasilThumb.terpasang ? 'sukses' : 'peringatan');
          } catch (e) {
            catat(id, 'Gagal pasang ulang thumbnail saat mulai: ' + e.message, 'peringatan');
          }
        }
      } else {
        catat(id, 'Membuat siaran YouTube otomatis lewat API (login sekali)…');
        br = await siapkanSiaranOtomatis(opsi.channelId, {
          judul: opsi.judul || rekam.judul,
          deskripsi: opsi.deskripsi || '',
          subtitleJudul: opsi.subtitleJudul || rekam.subtitleJudul || '',
          subtitleDeskripsi: opsi.subtitleDeskripsi || rekam.subtitleDeskripsi || '',
          tags: opsi.tags || [],
          kategoriId: opsi.kategoriId,
          privasi: opsi.privasi || 'unlisted',
          autoMulai: opsi.autoMulai !== false,
          autoStop: opsi.autoStop !== false,
          fps: info.fps || 30,
          orientasi: mauOriginal ? (info.orientasi || 'original') : ((mauVertikal || paksaVertikal) ? 'vertikal' : (info.orientasi || opsi.orientasi || 'mendatar')),
          thumbnail: opsi.thumbnail,
          madeWithAI: !!opsi.madeWithAI
        });
      }
      rekam.rtmpUrl = br.rtmpUrl;
      rekam.broadcastId = br.broadcastId;
      rekam.youtubeStreamId = br.streamId;
      rekam.otomatis = true;
      rekam.judulDipakai = br.judulDipakai || '';
      if (Array.isArray(br.subtitleTracks) && br.subtitleTracks.length) {
        rekam.subtitleTracksDipakai = br.subtitleTracks;
      }
      // Disimpan supaya tag bisa dipasang ULANG ke VOD saat siaran diakhiri
      // (poin 2 — saat masih live, YouTube mengabaikan tags).
      // POIN 5 — gunakan versi teks setelah spintax (yang benar-benar dipakai di YouTube).
      rekam.deskripsiDipakai = br.deskripsiDipakai || opsi.deskripsi || '';
      rekam.tagsDipakai = br.tagsDipakai || [];
      rekam.tagDitolak = br.tagDitolak || [];
      rekam.kategoriId = br.kategoriId || '';
      rekam.madeWithAI = !!opsi.madeWithAI;
      rekam.thumbnail = br.thumbnail || null;
      // Simpan hasil pemilihan thumbnail pertama. Retry berikutnya wajib
      // memakai gambar yang sama, bukan mengacak ulang folder.
      rekam.thumbnailOpsi = opsi.thumbnail ? { ...opsi.thumbnail } : null;
      if (rekam.thumbnailOpsi && br.thumbnail && br.thumbnail.jalurTerpilih) {
        rekam.thumbnailOpsi._pathTerpilih = br.thumbnail.jalurTerpilih;
      }
      if (opsi.thumbnail && opsi.thumbnail.mode && br.broadcastId) {
        // HEMAT KUOTA (thumbnails.set = 50 unit/panggilan).
        // Dulu: 6x pasang ulang berturut-turut SETELAH pemasangan awal, SELALU
        // dijalankan walau pemasangan awal sudah diterima YouTube → 300 unit
        // terbuang tiap siaran. Sekarang pemasangan awal dicatat; retry
        // propagasi hanya dijadwalkan kalau pemasangan awal GAGAL dengan galat
        // yang masih mungkin sembuh (video belum terpropagasi), dan langsung
        // berhenti pada keberhasilan pertama.
        const stT = statThumb(rekam);
        stT.total = Math.max(stT.total, 1);
        if (br.thumbnail && br.thumbnail.terpasang) {
          stT.sukses.dibuat = true;
          if (!br.thumbnail.dariEvent) stT.terakhirSukses = Date.now();
        } else if (br.thumbnail && galatThumbPermanen(br.thumbnail.alasan)) {
          stT.permanen = true;
          catat(id, 'Sampul tidak dicoba ulang: galat permanen (' + br.thumbnail.alasan + ')', 'peringatan');
        } else {
          jadwalkanThumb(id, 'dibuat', THUMB_PROPAGASI_MS, 'propagasi sampul');
        }
      }
      catat(id, `Siaran YouTube siap otomatis • ${br.resolusiCdn} • ${br.fpsCdn}` +
        (br.autoMulai ? ' • mulai otomatis' : '') + (br.autoStop ? ' • stop otomatis' : ''), 'sukses');
      if (br.judulDipakai) catat(id, `Judul (spintax): ${br.judulDipakai}`, 'info');
      if (Array.isArray(br.subtitleTracks) && br.subtitleTracks.length) {
        catat(id, `Template negara terbaca: ${br.subtitleTracks.length} blok · ` +
          br.subtitleTracks.slice(0, 12).map(t => `${t.nama || '?'}(${t.bahasa})`).join(', ') +
          (br.subtitleTracks.length > 12 ? '…' : ''), 'info');
      }
      // POIN 1 — laporkan kategori yang BENAR-BENAR terpasang supaya bisa
      // dicocokkan user dengan tampilan di YouTube Studio.
      catat(id, `Kategori siaran: ${br.kategoriNama || '-'} (id ${br.kategoriId || '-'})`, 'info');
      if (rekam.tagsDipakai.length) {
        // POIN 2 — jangan lagi mengklaim "terpasang" saat siaran baru mulai:
        // selama siaran berjalan YouTube mengabaikan tags, jadi yang benar
        // adalah menyatakan tag akan dipasang setelah siaran berakhir.
        const sudah = (br.tagTerpasangNyata || []).length;
        if (sudah === rekam.tagsDipakai.length) {
          catat(id, `${sudah}/${rekam.tagsDipakai.length} tag terpasang (dibaca ulang dari YouTube)`, 'sukses');
        } else if (br.galatMetadata) {
          catat(id, `${rekam.tagsDipakai.length} tag siap, tapi metadata GAGAL: ${br.galatMetadata}`, 'peringatan');
        } else {
          catat(id, `${rekam.tagsDipakai.length} tag akan dipasang setelah siaran diakhiri ` +
            '(YouTube mengabaikan tag selama siaran masih berjalan)', 'info');
        }
      } else {
        catat(id, 'Tidak ada tag yang dikirim untuk siaran ini', 'info');
      }
      // POIN 2 — hasil pemasangan sampul
      if (br.thumbnail) {
        catat(id, br.thumbnail.terpasang
          ? `Sampul terpasang: ${br.thumbnail.nama} (${br.thumbnail.asal})`
          : `Sampul GAGAL: ${br.thumbnail.alasan}`, br.thumbnail.terpasang ? 'sukses' : 'peringatan');
      }

    }

    // ── POIN 5: AUTO SUBTITLE (judul & deskripsi) ─────────────────────
    //  Poin ini hanya menyiapkan data localization judul/deskripsi per bahasa.
    //  BUKAN membuat caption/SRT dan tidak menunggu live selesai.
    if (rekam.autoSubtitle) {
      try {
        const sub = require('./subtitle');
        if (!rekam.judulDipakai) rekam.judulDipakai = judul;
        if (!rekam.deskripsiDipakai) rekam.deskripsiDipakai = opsi.deskripsi || '';

        const sumberJudul = String(opsi.subtitleJudul || rekam.subtitleJudul || opsi.judul || rekam.judul || '');
        const sumberDesk = String(opsi.subtitleDeskripsi || rekam.subtitleDeskripsi || opsi.deskripsi || rekam.deskripsi || '');
        const negaraBaru = sub.susunNegara(sumberJudul, sumberDesk);
        let tracks = Array.isArray(rekam.subtitleTracksDipakai) && rekam.subtitleTracksDipakai.length
          ? rekam.subtitleTracksDipakai
          : null;
        // Kalau field terjemahan punya banyak negara, jangan pakai track
        // lama yang cuma 1 bahasa (judul utama English).
        if (!tracks || (negaraBaru.adaBlok && negaraBaru.tracks.length > (tracks.length || 0))) {
          tracks = negaraBaru.tracks;
        }
        rekam.subtitleTracksDipakai = tracks || [];
        if (rekam.subtitleTracksDipakai[0]) {
          rekam.subtitleJudulDipakai = rekam.subtitleTracksDipakai[0].judul;
          rekam.subtitleDeskripsiDipakai = rekam.subtitleTracksDipakai[0].deskripsi;
        }
        const daftar = rekam.subtitleTracksDipakai
          .map(t => `${t.nama || t.bahasa} (${t.bahasa})`)
          .join(', ');
        catat(id, rekam.otomatis
          ? `Terjemahan judul & deskripsi disiapkan: ${rekam.subtitleTracksDipakai.length} bahasa${daftar ? ' — ' + daftar : ''} · dipasang langsung ke YouTube (bukan SRT)`
          : `Terjemahan judul & deskripsi disiapkan: ${rekam.subtitleTracksDipakai.length} bahasa — siaran kunci RTMP manual tidak punya id video, isi manual di YouTube Studio`,
          'sukses');
      } catch (e) {
        catat(id, 'Terjemahan judul & deskripsi gagal disiapkan: ' + e.message, 'peringatan');
      }
    }

    // Terjemahan tidak dipasang di sini. Selama upcoming/live YouTube
    // menerima permintaan lalu membuang localizations. Dipasang setelah
    // broadcast benar-benar complete. Lihat pasangMetadataSetelahSelesai().
    if (rekam.autoSubtitle && rekam.otomatis && rekam.broadcastId && rekam.channelId) {
      catat(id, 'Terjemahan menunggu siaran selesai. Selama masih live, YouTube tidak menyimpan kolom Studio.', 'info');
    }

    const tujuan = rekam.rtmpUrl.replace(/\/+$/, '');

    // 5) Jalankan FFmpeg
    const { args, startDetik = 0 } = bangunArgumen({
      berkas, rtmpUrl: tujuan, loop: opsi.loop !== false, mode, info,
      orientasi: opsi.orientasi, paksaVertikal, verticalStyle: rekam.verticalStyle
    });
    // STOP ditekan selagi aset/broadcast disiapkan → jangan nyalakan FFmpeg.
    if (rekam.status === 'dihentikan') {
      rekam.status = 'berhenti';
      if (rekam.otomatis && rekam.broadcastId) akhiriSiaran(rekam.channelId, rekam.broadcastId).catch(() => {});
      if (opsi.channelId) sedangSiapkan.delete(opsi.channelId);
      return ringkas(id);
    }
    rekam.status = 'menghubungkan';
    if (startDetik > 0) {
      const m = Math.floor(startDetik / 60);
      const d = startDetik % 60;
      catat(id, `Mulai acak dari ${m ? m + ' menit ' : ''}${d} detik (video asli, tanpa encode)`, 'info');
    }
    catat(id, 'Menghubungkan ke YouTube…');
    jalankanFFmpeg(id, args);

    if (opsi.channelId) sedangSiapkan.delete(opsi.channelId);
    return ringkas(id);
  } catch (e) {
    rekam.status = 'gagal';
    rekam.galat = samarkanKunci(e.message);
    rekam.selesai = new Date().toISOString();   // durasi berhenti bertambah
    catat(id, 'Gagal memulai: ' + rekam.galat, 'error');

    // ── POIN 7: broadcast yang sudah terlanjur dibuat JANGAN dibiarkan ────
    //  Kalau tidak dibatalkan, ia menggantung sebagai "upcoming" di YouTube
    //  — inilah yang membuat "1 siaran tapi upcoming banyak".
    if (rekam.broadcastId && rekam.channelId) {
      akhiriSiaran(rekam.channelId, rekam.broadcastId)
        .then(r => {
          if (r.ok) catat(id, 'Broadcast yang gagal dibatalkan di YouTube (status complete)', 'info');
          else catat(id, 'Broadcast gagal dibatalkan di YouTube: ' + r.alasan, 'peringatan');
        })
        .catch(() => {});
    }
    if (opsi.channelId) sedangSiapkan.delete(opsi.channelId);
    throw e;
  }
}

// ── Galat yang PASTI terulang bila perintah yang sama dijalankan lagi ──
//  Menyambung ulang untuk galat seperti ini hanya membuang waktu dan
//  membuat log makin membingungkan (di YouTube pun broadcast ikut
//  dibuat/diakhiri berkali-kali), padahal hasilnya pasti sama.
//
//  Contoh nyata yang pernah terjadi: opsi FFmpeg salah tempat antar versi
//  ('-thread_queue_size' sebelum '-i' pada FFmpeg build baru) menghasilkan
//  "Error opening input files: Invalid argument" — dulu aplikasi menyambung
//  ulang 4 kali lalu menyerah.
function galatMematikan(teks) {
  const t = String(teks || '');
  if (!t) return false;
  return [
    /Error opening input file/i,          // berkas tidak bisa dibuka
    /Error parsing options for input/i,   // opsi salah tempat / tidak dikenal
    /cannot be applied to input url/i,    // opsi dipasang di sisi yang salah
    /trying to apply an input option/i,   //   (mis. -thread_queue_size antar versi)
    /No such file or directory/i,         // berkas sumber hilang
    /Permission denied/i,                 // berkas tidak boleh dibaca
    /Unknown decoder|Decoder .* not found/i
  ].some(rx => rx.test(t));
}

/** Sembunyikan stream key supaya pesan galat aman ditampilkan / dikirim ke orang lain. */
function samarkanKunci(teks) {
  return String(teks || '').replace(/(rtmps?:\/\/[^\s'"]+\/)[^\s'"\/]+/gi, '$1****');
}

/** Alasan dari keluaran FFmpeg: baris galat terakhir, atau baris terakhir selain statistik. */
function alasanFFmpeg(s, kode) {
  const baris = String(s.stderr || '').split(/[\r\n]+/).map(x => x.trim()).filter(Boolean);
  const galat = baris.filter(x => /error|failed|refused|broken pipe|timed out|invalid|denied|no such/i.test(x) && !/^frame=/.test(x));
  const lain = baris.filter(x => !/^frame=/.test(x));
  const isi = (galat.length ? galat.slice(-3) : lain.slice(-2)).join(' | ');
  return samarkanKunci(`FFmpeg berhenti (kode ${kode})${isi ? ': ' + isi : ' tanpa pesan'}`).slice(0, 600);
}

function jalankanFFmpeg(id, args) {
  const rekam = siaran.get(id);
  if (!rekam) return;

  // Cek durasi SEBELUM spawn: kalau waktu selesai absolut sudah lewat, jangan mulai FFmpeg lagi.
  if ((rekam.durasiTotalDetik || rekam.durasiMenit) > 0 && rekam.waktuSelesaiMs && Date.now() >= rekam.waktuSelesaiMs) {
    catat(id, 'Durasi sudah habis sebelum restart → stop otomatis', 'info');
    setTimeout(async () => {
      try { await hentikanLive(id, { alasan: 'durasi habis' }); } catch (_) {}
    }, 100);
    return;
  }

  const p = spawn(ffmpegPath, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

  // ── Stop OTOMATIS sesuai durasi (item 5) ─────────────────────────────
  //  Permintaan user: "stop otomatis sesuai mau durasi berapa begitu".
  //  PENTING: pakai waktu selesai ABSOLUT (waktuSelesaiMs) supaya timer
  //  tidak di-reset setiap kali FFmpeg restart (loop video / reconnect).
  //  Kalau di-reset, durasi 1 jam bisa jadi ngelive terus.
  if ((rekam.durasiTotalDetik || rekam.durasiMenit) > 0) {
    const totalMs = (rekam.durasiTotalDetik > 0 ? rekam.durasiTotalDetik : rekam.durasiMenit * 60) * 1000;
    // Set waktu selesai absolut hanya sekali (saat pertama kali FFmpeg jalan).
    if (!rekam.waktuSelesaiMs) {
      rekam.waktuSelesaiMs = Date.now() + totalMs;
      rekam.mulaiDurasiMs = Date.now();
    }
    const sisaMs = Math.max(0, rekam.waktuSelesaiMs - Date.now());
    // Jangan pasang timer ganda saat proses dijalankan ulang (sambung ulang).
    if (rekam.batasTimer) { clearTimeout(rekam.batasTimer); rekam.batasTimer = null; }

    // Kalau waktu sudah habis, stop segera (jangan mulai FFmpeg lagi).
    if (sisaMs <= 0) {
      catat(id, 'Durasi sudah habis sebelum restart → stop otomatis', 'info');
      setTimeout(async () => {
        try { await hentikanLive(id, { alasan: 'durasi habis' }); } catch (_) {}
      }, 100);
      return;
    }

    const pasangStop = (ms, alasan = 'durasi habis') => {
      if (rekam.batasTimer) clearTimeout(rekam.batasTimer);
      const tunda = Math.max(0, ms);
      rekam.batasTimer = setTimeout(async () => {
        const s = siaran.get(id);
        if (!s || ['selesai', 'berhenti', 'gagal', 'terputus'].includes(s.status)) return;
        catat(id, `Durasi habis (${alasan}) → siaran dihentikan otomatis`, 'info');
        logbuf.info('live', `Siaran ${id}: ${alasan}, stop otomatis`);
        try { await hentikanLive(id, { alasan }); } catch (e) { logbuf.galat('live', 'Stop otomatis gagal: ' + e.message); }
      }, tunda);
      rekam.batasTimer.unref?.();
    };

    if (rekam.perpanjangPenonton && sisaMs > 600000) {
      // Cek berulang, sekitar 9 menit sebelum endstream, bisa extend sampai max kali
      const BUFFER_MS = 9 * 60 * 1000;
      const cekMs = Math.max(0, sisaMs - BUFFER_MS);
      rekam.extendCount = 0;

      const lakukanCek = async () => {
        const s = siaran.get(id);
        if (!s || ['selesai', 'berhenti', 'gagal', 'terputus'].includes(s.status)) return;
        let penonton = 0;
        try {
          if (s.broadcastId && s.channelId) {
            const kred = require('./kredensial');
            const url = `https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=${encodeURIComponent(s.broadcastId)}`;
            const data = await kred.fetchYt(s.channelId, url, { method: 'GET' });
            penonton = Number(data?.items?.[0]?.liveStreamingDetails?.concurrentViewers || 0);
          }
        } catch (e) {
          logbuf.galat('live', `Gagal cek penonton ${id}: ${e.message}`);
          catat(id, 'Gagal cek jumlah penonton, lanjut sesuai jadwal', 'info');
        }
        // Ambil threshold, durasi extend, dan max extend dari channel settings
        let minVisitor = 2;
        let extendMenit = 60;
        let maxExtend = 2;
        try {
          if (s.channelId) {
            const db = require('./db');
            const rs = db.getDB().exec('SELECT settings_json FROM live_channel_settings WHERE channel_id = ? LIMIT 1', [s.channelId]);
            if (rs.length && rs[0].values.length) {
              const st = JSON.parse(rs[0].values[0][0] || '{}') || {};
              minVisitor = Number(st.minVisitor ?? st.acakMinVisitor) || 2;
              extendMenit = Number(st.extendMenit ?? st.acakExtendMenit) || 60;
              maxExtend = Number(st.maxExtend ?? st.acakMaxExtend) || 2;
            }
          }
        } catch (_) {}
        const sudahExtend = s.extendCount || 0;
        if (penonton > minVisitor && sudahExtend < maxExtend) {
          s.extendCount = sudahExtend + 1;
          const tambahMs = extendMenit * 60 * 1000;
          catat(id, `Penonton online ${penonton} > ${minVisitor} → perpanjang ke-${s.extendCount}/${maxExtend} (+ ${extendMenit} menit)`, 'sukses');
          logbuf.info('live', `Siaran ${id}: penonton ${penonton}, perpanjang ke-${s.extendCount} (+ ${extendMenit} menit)`);
          // Update durasi rencana + waktu selesai absolut
          s.durasiTotalDetik = (s.durasiTotalDetik || 0) + (extendMenit * 60);
          s.durasiMenit = Math.ceil(s.durasiTotalDetik / 60);
          if (s.waktuSelesaiMs) s.waktuSelesaiMs += tambahMs;
          else s.waktuSelesaiMs = Date.now() + BUFFER_MS + tambahMs;

          // Waktu tersisa sampai end baru = buffer (9 menit) + durasi extend yang baru ditambahkan
          const sisaSampaiEndBaru = BUFFER_MS + tambahMs;

          if (s.extendCount < maxExtend) {
            // Jadwalkan cek berikutnya 9 menit sebelum end baru
            // (bukan setelah full extendMenit)
            const cekBerikutMs = sisaSampaiEndBaru - BUFFER_MS; // = tambahMs
            if (rekam.batasTimer) clearTimeout(rekam.batasTimer);
            rekam.batasTimer = setTimeout(lakukanCek, cekBerikutMs);
            rekam.batasTimer.unref?.();
            const jamCekBerikut = new Date(Date.now() + cekBerikutMs).toLocaleTimeString('id-ID');
            catat(id, `Extend ke-${s.extendCount} aktif. Cek lagi sekitar ${jamCekBerikut} (9 menit sebelum end baru)`);
          } else {
            // Sudah max extend, stop di akhir extend ini
            pasangStop(sisaSampaiEndBaru, `perpanjang ke-${s.extendCount} habis (max)`);
          }
        } else {
          catat(id, `Penonton online ${penonton} ≤ ${minVisitor} atau sudah max extend (${sudahExtend}/${maxExtend}) → stop sesuai jadwal`, 'info');
          pasangStop(BUFFER_MS, 'durasi habis');
        }
      };

      rekam.batasTimer = setTimeout(lakukanCek, cekMs);
      rekam.batasTimer.unref?.();
      const jamCek = new Date(Date.now() + cekMs).toLocaleTimeString('id-ID');

      // Log setelan yang akan dipakai supaya mudah dicek
      let infoSetelan = '';
      try {
        if (rekam.channelId) {
          const db = require('./db');
          const rs = db.getDB().exec('SELECT settings_json FROM live_channel_settings WHERE channel_id = ? LIMIT 1', [rekam.channelId]);
          if (rs.length && rs[0].values.length) {
            const st = JSON.parse(rs[0].values[0][0] || '{}') || {};
            const minV = Number(st.minVisitor ?? st.acakMinVisitor) || 2;
            const extM = Number(st.extendMenit ?? st.acakExtendMenit) || 60;
            const maxE = Number(st.maxExtend ?? st.acakMaxExtend) || 2;
            infoSetelan = ` (threshold >${minV} viewer, +${extM} menit, max ${maxE}x)`;
          }
        }
      } catch (_) {}

      catat(id, `Mode perpanjang penonton aktif${infoSetelan}: cek viewer sekitar ${jamCek} (9 menit sebelum end)`);
    } else {
      pasangStop(sisaMs);
    }

    const jamStop = new Date(rekam.waktuSelesaiMs || (Date.now() + sisaMs)).toLocaleTimeString('id-ID');
    const label = labelDurasi(rekam.durasiTotalDetik || rekam.durasiMenit * 60);
    catat(id, rekam.durasiAcak
      ? `Random end live: durasi ${label} (acak dari rentang ${rekam.durasiMin}–${rekam.durasiMax} menit) → stop sekitar ${jamStop}`
      : `Stop otomatis dipasang: ${label} dari sekarang (${jamStop})`);
  }
  rekam.proses = p;
  rekam.mulaiProses = Date.now();

  const tafsir = (teks) => {
    rekam.stderr += teks;
    if (rekam.stderr.length > 20000) rekam.stderr = rekam.stderr.slice(-20000);
    // Baris statistik: frame= 1234 fps= 30 q=.. size=.. time=.. bitrate=.. speed=..
    const mFps = teks.match(/fps=\s*([\d.]+)/);
    const mBit = teks.match(/bitrate=\s*([\d.]+\s*\w+)/);
    const mSpd = teks.match(/speed=\s*([\d.]+x)/);
    const mWkt = teks.match(/time=\s*([\d:.]+)/);
    const mFrm = teks.match(/frame=\s*(\d+)/);
    const mDrop = teks.match(/drop=\s*(\d+)/);
    if (mFps) rekam.fps = Number(mFps[1]);
    if (mBit) rekam.bitrate = mBit[1].replace(/\s+/g, '');
    if (mSpd) rekam.speed = mSpd[1];
    if (mWkt) rekam.waktuProses = mWkt[1];
    if (mFrm) rekam.frame = Number(mFrm[1]);
    if (mDrop) rekam.dropFrame = Number(mDrop[1]);

    // Baris "Stream #" muncul saat berkas SUMBER dibaca, sebelum RTMP tersambung.
    // Bukti yang sah hanyalah statistik frame (data sudah mengalir ke tujuan).
    // Hitungan putus baru dinolkan setelah sambungan stabil 60 detik.
    if (rekam.status === 'live' && Date.now() - rekam.mulaiProses > 60000) rekam.putus = 0;
    if (/frame=\s*[1-9]/.test(teks) && rekam.status !== 'dihentikan') {
      if (rekam.status !== 'live') {
        rekam.status = 'live';
        rekam.galat = '';
        catat(id, 'LIVE — data terkirim ke YouTube', 'sukses');

        // Paksa YouTube mengubah status broadcast menjadi LIVE
        // (bukan hanya membuat event upcoming)
        if (rekam.otomatis && rekam.broadcastId && rekam.channelId) {
          pastikanBroadcastLive(rekam.channelId, rekam.broadcastId, rekam.youtubeStreamId, id)
            .catch(e => catat(id, 'Gagal memaksa live: ' + e.message, 'peringatan'));
        }

        // PENTING: thumbnail jangan hanya dipasang saat broadcast dibuat.
        // YouTube dapat mengganti/menahan thumbnail live ketika stream baru
        // benar-benar masuk ke status LIVE. Pasang ulang setelah FFmpeg
        // terdeteksi mengirim data, lalu ulangi dengan jarak makin panjang.
        if (rekam.otomatis && rekam.broadcastId && rekam.channelId &&
            rekam.thumbnailOpsi && rekam.thumbnailOpsi.mode) {
          // HEMAT: dulu 4x (1s, 5s, 20s, 60s) tanpa syarat = 200 unit. Sekarang
          // SATU kali setelah siaran benar-benar live; pemasangan kedua hanya
          // sebagai cadangan kalau yang pertama gagal (otomatis dilewati
          // setelah ada yang berhasil). Tetap background dan memakai gambar
          // yang sama dengan pemilihan pertama.
          jadwalkanThumb(id, 'live', THUMB_SAAT_LIVE_MS, 'setelah LIVE');
        }

        // Jangan pasang terjemahan selama masih LIVE. YouTube menerima
        // PUT lalu membuang localizations sampai broadcast complete.
      }
    }
    if (/Error|error|failed|Connection refused|Broken pipe/i.test(teks) && !/error concealment/i.test(teks)) {
      rekam.galatTerakhir = teks.trim().split('\n').pop();
    }
  };

  p.stderr.on('data', d => tafsir(d.toString()));
  p.stdout.on('data', d => tafsir(d.toString()));

  p.on('error', (e) => {
    rekam.status = 'gagal';
    rekam.galat = e.message;
    catat(id, 'FFmpeg gagal dijalankan: ' + e.message, 'error');
  });

  p.on('close', (kode) => {
    const s = siaran.get(id);
    if (!s) return;
    // Timer stop-otomatis tidak boleh hidup setelah proses tutup.
    if (s.batasTimer) { clearTimeout(s.batasTimer); s.batasTimer = null; }
    bersihkanJadwalLocalization(s);
    // Tandai waktu berakhir supaya durasi berhenti bertambah setelah
    // siaran selesai/dihentikan (dulu durasi selalu 0s).
    s.selesai = s.selesai || new Date().toISOString();
    if (s.status === 'dihentikan') { s.status = 'berhenti'; catat(id, 'Siaran dihentikan', 'info'); return; }

    // Live abadi tidak pernah "habis": keluar dengan kode 0 pun dianggap putus.
    if (kode === 0 && !s.abadi) {
      // Kalau looping + acak start aktif, jangan akhiri siaran.
      // Langsung restart FFmpeg dengan posisi acak baru.
      const info = s.info || {};
      const durasi = Number(info.durasi || 0);
      const inginLoopAcak = s.autoUlang !== false && durasi > 30 && !s.paksaVertikal;
      if (inginLoopAcak && s.status !== 'dihentikan') {
        // Cek apakah durasi jadwal sudah habis sebelum restart loop
        if (s.waktuSelesaiMs && Date.now() >= s.waktuSelesaiMs) {
          catat(id, 'Durasi jadwal habis saat video selesai → stop, tidak loop lagi', 'info');
          setTimeout(async () => {
            try { await hentikanLive(id, { alasan: 'durasi habis' }); } catch (_) {}
          }, 200);
          return;
        }
        catat(id, 'Video habis — mulai ulang dari posisi acak baru', 'info');
        setTimeout(() => {
          const skrg = siaran.get(id);
          if (!skrg || skrg.status === 'dihentikan' || skrg.status === 'berhenti') return;
          skrg.status = 'menyambung';
          skrg.selesai = '';
          const { args, startDetik = 0 } = bangunArgumen({
            berkas: skrg.berkas, rtmpUrl: skrg.rtmpUrl, loop: true,
            mode: skrg.modeDipakai, info: skrg.info,
            orientasi: skrg.orientasiDiminta, paksaVertikal: !!skrg.paksaVertikal,
            verticalStyle: skrg.verticalStyle
          });
          if (startDetik > 0) {
            const m = Math.floor(startDetik / 60);
            const d = startDetik % 60;
            catat(id, `Loop acak mulai dari ${m ? m + ' menit ' : ''}${d} detik`, 'info');
          }
          jalankanFFmpeg(id, args);
        }, 800); // jeda singkat agar RTMP sempat lepas
        return;
      }

      // Kalau tidak looping / tidak acak → akhiri seperti biasa
      s.status = 'selesai';
      catat(id, 'Siaran selesai (berkas habis / tanpa pengulangan)', 'sukses');
      if (s.otomatis && s.broadcastId && s.channelId) {
        akhiriSiaran(s.channelId, s.broadcastId)
          .then(r => {
            catat(id, r.ok
              ? 'Siaran diakhiri di YouTube (status complete)'
              : 'Gagal mengakhiri siaran di YouTube: ' + r.alasan, r.ok ? 'sukses' : 'peringatan');
            if (r.ok) {
              pasangMetadataSetelahSelesai(id);
              jadwalkanThumb(id, 'selesai', THUMB_SETELAH_SELESAI_MS, 'siaran berakhir');
            }
          })
          .catch(() => {});
      }
      return;
    }

    s.status = 'terputus';
    s.galat = alasanFFmpeg(s, kode);
    s.stderr = '';   // percobaan berikutnya tidak mewarisi pesan lama
    catat(id, s.galat, 'peringatan');

    //  Galat yang pasti terulang → langsung ke jalur "berhenti", jangan
    //  habiskan waktu 5+10+20+40 detik untuk mencoba hal yang sama.
    if (galatMematikan(s.galatTerakhir)) {
      catat(id, 'Galat di atas tidak bisa diperbaiki dengan menyambung ulang — ' +
        'siaran dihentikan agar tidak menunggu sia-sia', 'error');
      s.putus = s.maksPutus;
    }

    if (s.autoUlang && s.putus < s.maksPutus) {
      // Kalau durasi jadwal sudah habis, jangan sambung ulang
      if (s.waktuSelesaiMs && Date.now() >= s.waktuSelesaiMs) {
        catat(id, 'Durasi jadwal habis saat terputus → stop, tidak sambung ulang', 'info');
        setTimeout(async () => {
          try { await hentikanLive(id, { alasan: 'durasi habis' }); } catch (_) {}
        }, 200);
        return;
      }
      s.putus++;
      const jeda = Math.min(5000 * Math.pow(2, s.putus - 1), 60000);
      catat(id, `Sambung ulang #${s.putus} dalam ${Math.round(jeda / 1000)} detik`, 'peringatan');
      setTimeout(() => {
        const skrg = siaran.get(id);
        if (!skrg || !skrg.autoUlang || skrg.status === 'dihentikan') return;
        skrg.status = 'menyambung';
        skrg.selesai = '';   // hidup lagi → durasi lanjut berjalan
        const { args, startDetik = 0 } = bangunArgumen({
          berkas: skrg.berkas, rtmpUrl: skrg.rtmpUrl, loop: true,
          mode: skrg.modeDipakai, info: skrg.info,
          orientasi: skrg.orientasiDiminta, paksaVertikal: !!skrg.paksaVertikal,
          verticalStyle: skrg.verticalStyle
        });
        if (startDetik > 0) {
          const m = Math.floor(startDetik / 60);
          const d = startDetik % 60;
          catat(id, `Sambung ulang mulai acak dari ${m ? m + ' menit ' : ''}${d} detik`, 'info');
        }
        jalankanFFmpeg(id, args);
      }, jeda);
    } else if (s.putus >= s.maksPutus) {
      s.status = 'gagal';
      catat(id, galatMematikan(s.galatTerakhir)
        ? 'Siaran dihentikan — penyebabnya galat di atas (tidak akan berubah bila diulang)'
        : 'Batas sambung ulang tercapai — siaran dihentikan', 'error');
      // ── POIN 7: hentikan juga di YouTube supaya tidak menggantung ───────
      if (s.otomatis && s.broadcastId && s.channelId) {
        akhiriSiaran(s.channelId, s.broadcastId)
          .then(r => {
            if (r.ok) {
              catat(id, 'Siaran diakhiri di YouTube (status complete)', 'sukses');
              pasangMetadataSetelahSelesai(id);
              jadwalkanThumb(id, 'selesai', THUMB_SETELAH_SELESAI_MS, 'siaran berakhir');
            } else {
              catat(id, 'Gagal mengakhiri siaran di YouTube: ' + r.alasan, 'peringatan');
            }
          })
          .catch(() => {});
      }
    }
  });
}

// ── Pasang tag ke VOD SETELAH siaran diakhiri ─────────────────────────
//
//  POIN 2 (laporan user: "untuk tags belum terisi di live").
//
//  Kenapa harus SETELAH siaran berakhir: selama broadcast masih live,
//  `videos.update` menerima permintaan dengan HTTP 200 tetapi `tags`
//  TIDAK disimpan. Setelah siaran menjadi VOD (status complete), tag
//  baru benar-benar bisa menempel.
//
//  Karena itu: tunggu YouTube memproses VOD (±5 detik), pasang, lalu
//  BACA ULANG untuk membuktikan hasilnya — bukan mengasumsikan berhasil.
//  Hasilnya dilaporkan ke log aplikasi dengan angka nyata (x/y tag).
// ── Pemasangan sampul HEMAT KUOTA ─────────────────────────────────────
//  thumbnails.set = 50 unit. Aturan:
//   • tiap FASE (dibuat / live / selesai) cukup SATU pemasangan yang diterima;
//   • retry hanya untuk yang GAGAL, dan berhenti pada keberhasilan pertama;
//   • galat permanen (kanal belum terverifikasi, izin, format) → tidak diulang;
//   • satu pemasangan berjalan sekaligus, dan ada batas total per siaran.
const MAKS_THUMB_PER_SIARAN = 8;
const THUMB_PROPAGASI_MS = [4000, 15000, 45000];     // setelah bind, hanya bila pasang awal gagal
const THUMB_SAAT_LIVE_MS = [10000, 45000];           // yang kedua hanya jika pertama gagal
const THUMB_SETELAH_SELESAI_MS = [6000, 30000];      // yang kedua hanya jika pertama gagal

function galatThumbPermanen(pesan) {
  return /verifikasi|izin|permission|forbidden|format|ukuran|too small|minimum|dimension|belum login|tidak ada token|tidak bisa dibaca|tidak bisa disiapkan|quota|rateLimit|exceeded|kuota/i
    .test(String(pesan || ''));
}

// Jangan ganti sampul terlalu sering: pemasangan ulang di fase live/selesai dilewati bila
// sampul baru saja diterima YouTube (< 30 menit), atau kuota harian credential sudah mepet.
const THUMB_JEDA_SUKSES_MS = 30 * 60 * 1000;
function kuotaMepetThumb(channelId) {
  try {
    const kred = require('./kredensial');
    const k = kred.kredensialUntukChannel(channelId);
    if (!k || !k.id) return false;
    const p = kred.pakaiHariIni(k.id);
    return !!p.habis || p.unit >= 0.9 * (kred.KUOTA_HARIAN || 10000);
  } catch (_) { return false; }
}

function statThumb(s) {
  if (!s.thumbStat) s.thumbStat = { sukses: {}, permanen: false, total: 0, jalan: false };
  return s.thumbStat;
}

/** Jadwalkan pemasangan sampul untuk satu fase; timer yang tersisa otomatis batal bila sudah sukses. */
function jadwalkanThumb(id, fase, daftarMs, label) {
  for (const ms of daftarMs) {
    const t = setTimeout(() => {
      pasangUlangThumbnail(id, `${label} +${Math.round(ms / 1000)}s`, { tungguMs: 0, fase });
    }, ms);
    t.unref?.();
  }
}

function pasangUlangThumbnail(id, alasan = '', { tungguMs = 6000, fase = 'umum' } = {}) {
  const s = siaran.get(id);
  if (!s || !s.otomatis || !s.broadcastId || !s.channelId) return;
  const opsi = s.thumbnailOpsi;
  if (!opsi || !opsi.mode) return;
  const st = statThumb(s);
  if (st.sukses[fase] || st.permanen || st.jalan || st.total >= MAKS_THUMB_PER_SIARAN) return;
  // Fase sebelum selesai tidak ada gunanya lagi kalau siaran sudah berakhir.
  if (fase !== 'selesai' && ['selesai', 'berhenti', 'gagal', 'dihentikan'].includes(s.status)) return;
  // Fase opsional (live/selesai): lewati bila baru sukses atau kuota mepet. Fase 'dibuat' (wajib) tidak.
  if (fase === 'live' || fase === 'selesai') {
    if (st.terakhirSukses && Date.now() - st.terakhirSukses < THUMB_JEDA_SUKSES_MS) {
      st.sukses[fase] = true;
      return;
    }
    if (kuotaMepetThumb(s.channelId)) return;
  }
  st.jalan = true;   // kunci diambil SEBELUM menunggu supaya timer lain tidak menumpuk
  const jalan = async () => {
    try {
      if (tungguMs) await new Promise(r => setTimeout(r, tungguMs));
      if (st.sukses[fase] || st.permanen || st.total >= MAKS_THUMB_PER_SIARAN) return;
      st.total++;
      catat(id, `Memasang ulang sampul ke YouTube (${alasan || 'ulang'})…`);
      const thumb = require('./thumb');
      const opsiPakai = { ...opsi, _pathTerpilih: s.thumbnailOpsi?._pathTerpilih || '' };
      const h = await thumb.pasangThumbnail(s.channelId, s.broadcastId, opsiPakai);
      if (h && h.jalurTerpilih && s.thumbnailOpsi) s.thumbnailOpsi._pathTerpilih = h.jalurTerpilih;
      s.thumbnail = h;
      if (h && h.terpasang) { st.sukses[fase] = true; st.terakhirSukses = Date.now(); }
      else if (h && galatThumbPermanen(h.alasan)) st.permanen = true;
      catat(id, h.terpasang
        ? `Sampul terpasang ulang: ${h.nama}`
        : `Sampul masih gagal: ${h.alasan}${st.permanen ? ' (galat permanen — tidak diulang)' : ''}`, h.terpasang ? 'sukses' : 'peringatan');
    } catch (e) {
      catat(id, 'Gagal memasang ulang sampul: ' + e.message, 'peringatan');
    } finally {
      st.jalan = false;
    }
  };
  jalan();
}

async function siaranSudahComplete(channelId, broadcastId) {
  try {
    const tokenMod = require('./token');
    const { accessToken } = await tokenMod.tokenAkses(channelId);
    const r = await fetch(
      'https://www.googleapis.com/youtube/v3/liveBroadcasts?part=status&id=' + encodeURIComponent(broadcastId),
      { headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' } }
    );
    try { require('./kredensial').catat(channelId, 'liveBroadcasts.list'); } catch (_) {}
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, status: '', alasan: (j.error && j.error.message) || ('HTTP ' + r.status) };
    const st = j.items && j.items[0] && j.items[0].status && j.items[0].status.lifeCycleStatus;
    return { ok: String(st || '').toLowerCase() === 'complete', status: st || 'tidak diketahui', alasan: '' };
  } catch (e) {
    return { ok: false, status: '', alasan: e.message };
  }
}

function pasangMetadataSetelahSelesai(id) {
  const s = siaran.get(id);
  if (!s) return;
  // Sekali per siaran: beberapa jalur penutupan bisa memanggil ini berurutan
  // untuk broadcast yang sama; PUT kedua hanya membuang 50 unit.
  if (s.metadataSetelahSelesaiMulai) return;
  s.metadataSetelahSelesaiMulai = true;
  // Sukses saat live tidak dihitung. Paksa pasang ulang setelah complete.
  s.localizationTerpasang = false;
  s.localizationCoba = 0;
  s.localizationPut = 0;
  s.localizationStopKuota = false;
  const jalan = async () => {
    const skrg = siaran.get(id);
    if (!skrg || !skrg.broadcastId || !skrg.channelId) return;
    const cek = await siaranSudahComplete(skrg.channelId, skrg.broadcastId);
    if (!cek.ok) {
      catat(id, 'Terjemahan ditunda: siaran YouTube masih ' + (cek.status || cek.alasan || 'belum complete') + '. YouTube membuang kolom sebelum VOD.', 'info');
      if (skrg.autoSubtitle) jadwalLocalization(id, 20000, 'tunggu complete');
      // Tag-saja (tanpa terjemahan) juga perlu menunggu complete: cek ulang murah
      // (liveBroadcasts.list = 1 unit), maksimal 3x, lalu PUT hanya setelah complete.
      skrg.metaCobaComplete = (skrg.metaCobaComplete || 0) + 1;
      if (!skrg.autoSubtitle && skrg.metaCobaComplete <= 3 && skrg.tagsDipakai && skrg.tagsDipakai.length) {
        skrg.metadataSetelahSelesaiMulai = false;
        const t = setTimeout(() => pasangMetadataSetelahSelesai(id), 20000);
        t.unref?.();
      }
      return;
    }
    // Satu jalur dulu: tag + terjemahan dalam PUT yang sama, lalu baru
    // jadwal ulang kalau baca-ulang belum melihat kolomnya.
    if (skrg.tagsDipakai && skrg.tagsDipakai.length) {
      await pasangTagKeVod(id, { tungguMs: 0 });
    }
    if (skrg.autoSubtitle && !skrg.localizationTerpasang) {
      mulaiJadwalLocalization(id);
    }
  };
  jalan().catch(e => catat(id, 'Gagal menjadwalkan metadata VOD: ' + e.message, 'peringatan'));
}

function pasangTagKeVod(id, { tungguMs = 5000 } = {}) {
  const s = siaran.get(id);
  if (!s) return;
  if (!s.otomatis || !s.broadcastId || !s.channelId) return;
  if (!s.tagsDipakai || !s.tagsDipakai.length) return;

  const jalan = async () => {
    try {
      if (tungguMs) await new Promise(r => setTimeout(r, tungguMs));
      catat(id, `Memasang ${s.tagsDipakai.length} tag ke video setelah siaran berakhir…`);
      const m = await terapkanMetadataVideo(s.channelId, s.broadcastId, {
        judul: s.judulDipakai || s.judul,
        deskripsi: s.deskripsiDipakai || '',
        tags: s.tagsDipakai,
        kategoriId: s.kategoriId,
        tracks: s.subtitleTracksDipakai || [],
        bahasaUtama: (s.subtitleTracksDipakai && s.subtitleTracksDipakai[0] && s.subtitleTracksDipakai[0].bahasa) || 'id',
        madeWithAI: !!s.madeWithAI
      });
      const jml = (m.tagTerpasang || []).length;
      const total = s.tagsDipakai.length;
      if (m.ok) {
        catat(id, `${jml}/${total} tag TERPASANG di video (dibaca ulang dari YouTube)`, 'sukses');
        if (m.lokalisasiTersimpan) {
          s.localizationTerpasang = true;
          catat(id, 'Kolom terjemahan ikut TERSIMPAN di PUT tag', 'sukses');
        }
      } else if (m.galatLokalisasi) {
        catat(id, 'Tag terkirim tapi terjemahan belum TERSIMPAN: ' + m.galatLokalisasi, 'peringatan');
      } else if (m.galat) {
        catat(id, `Tag GAGAL dipasang: ${m.galat}`, 'peringatan');
      } else {
        catat(id, `Tag belum menempel: ${jml}/${total} tersimpan, ditolak: ${(m.tagDitolak || []).join(', ')}`, 'peringatan');
      }
    } catch (e) {
      catat(id, 'Gagal memasang tag ke video: ' + e.message, 'peringatan');
    }
  };
  return jalan();
}

// ── POIN 5: Pasang TERJEMAHAN judul & deskripsi saat broadcast dibuat ──
//
//  Bukan caption/SRT. Dipasang lewat videos.update `localizations`
//  supaya di YouTube Studio muncul di tab Terjemahan (Judul & deskripsi
//  = Dipublikasikan, Subtitel tetap "-").
// Retry hemat kuota: videos.update = 50 unit. Jangan tembak tiap detik.
// Pola: 20s → 1m → 3m → 10m → 30m → 1 jam. Maks 4x PUT per siaran (dulu 8x = 400 unit).
const JEDA_LOCALIZATION_MS = [20000, 60000, 180000, 600000, 1800000, 3600000];
const MAKS_PUT_LOCALIZATION = 4;

function bersihkanJadwalLocalization(s) {
  if (!s) return;
  if (s.localizationTimer) {
    clearTimeout(s.localizationTimer);
    s.localizationTimer = null;
  }
}

function jadwalLocalization(id, ms, label) {
  const s = siaran.get(id);
  if (!s || s.localizationTerpasang || s.localizationStopKuota) return;
  bersihkanJadwalLocalization(s);
  s.localizationTimer = setTimeout(() => {
    cobaLocalizationSekarang(id, label);
  }, Math.max(0, Number(ms) || 0));
  s.localizationTimer.unref?.();
}

function mulaiJadwalLocalization(id) {
  const s = siaran.get(id);
  if (!s) return;
  s.localizationTerpasang = false;
  s.localizationCoba = 0;
  s.localizationPut = 0;
  s.localizationStopKuota = false;
  s.localizationJalan = false;
  catat(id, 'Judul & deskripsi per bahasa: cek/pasang hemat kuota (bukan SRT, maks 4x update)', 'info');
  jadwalLocalization(id, JEDA_LOCALIZATION_MS[0], 'awal 20s');
}

function cobaLocalizationSekarang(id, label) {
  const s = siaran.get(id);
  if (!s || s.localizationTerpasang || s.localizationStopKuota) {
    return Promise.resolve({ ok: true, sudah: true });
  }
  if (!s.autoSubtitle || !s.otomatis || !s.broadcastId || !s.channelId) {
    return Promise.resolve({ ok: false, alasan: 'siaran tidak otomatis / tanpa id video' });
  }
  if (s.localizationJalan) return Promise.resolve({ ok: false, alasan: 'masih berjalan' });
  s.localizationJalan = true;

  const putLagi = (s.localizationPut || 0) < MAKS_PUT_LOCALIZATION;

  return pasangSubtitleKeVod(id, {
    tungguMs: 0,
    maksCoba: 1,
    jedaMs: 0,
    segera: true,
    hanyaCek: !putLagi
  })
    .then(h => {
      const skrg = siaran.get(id);
      if (!skrg) return h;
      skrg.localizationJalan = false;
      if (h && h.putDipakai) skrg.localizationPut = (skrg.localizationPut || 0) + 1;
      if (h && h.berhentiKuota) {
        skrg.localizationStopKuota = true;
        bersihkanJadwalLocalization(skrg);
        catat(id, 'Stop pasang judul/deskripsi per bahasa: kuota YouTube API habis. Jangan dipaksa.', 'peringatan');
        return h;
      }
      if (h && h.ok) {
        skrg.localizationTerpasang = true;
        bersihkanJadwalLocalization(skrg);
        catat(id, `Judul & deskripsi per bahasa sesuai kolom (${label || 'ok'})${h.sudahAda ? ' — sudah ada, tanpa update ekstra' : ''}${h.putDipakai ? ` · PUT ke-${skrg.localizationPut}` : ''}`, 'sukses');
        return h;
      }
      skrg.localizationCoba = (skrg.localizationCoba || 0) + 1;
      const alasan = (h && h.alasan) || 'belum siap';
      const masihSiaran = STATUS_AKTIF.includes(skrg.status) || skrg.status === 'menyiapkan';
      if (masihSiaran) {
        catat(id, `Kolom ditunda (${label}): siaran masih berjalan, YouTube membuang terjemahan`, 'info');
        return h;
      }
      if (!putLagi && (skrg.localizationPut || 0) >= MAKS_PUT_LOCALIZATION) {
        catat(id, `Batas ${MAKS_PUT_LOCALIZATION}x update tercapai. Cek berkala tanpa PUT. ${alasan}`, 'peringatan');
      }
      const idx = Math.min(skrg.localizationCoba, JEDA_LOCALIZATION_MS.length - 1);
      const jeda = JEDA_LOCALIZATION_MS[idx];
      catat(id, `Kolom belum lengkap (${label}): ${alasan} — cek lagi ${Math.round(jeda / 1000)}s (PUT ${skrg.localizationPut || 0}/${MAKS_PUT_LOCALIZATION})`, 'info');
      jadwalLocalization(id, jeda, `ulang ke-${skrg.localizationCoba + 1}`);
      return h;
    })
    .catch(e => {
      const skrg = siaran.get(id);
      if (!skrg) return { ok: false, alasan: e.message };
      skrg.localizationJalan = false;
      skrg.localizationCoba = (skrg.localizationCoba || 0) + 1;
      if (/quota|dailyLimit|exceeded/i.test(e.message)) {
        skrg.localizationStopKuota = true;
        bersihkanJadwalLocalization(skrg);
        catat(id, 'Stop pasang judul/deskripsi: kuota API — ' + e.message, 'peringatan');
        return { ok: false, alasan: e.message, berhentiKuota: true };
      }
      const masihSiaran = STATUS_AKTIF.includes(skrg.status) || skrg.status === 'menyiapkan';
      catat(id, `Localization gagal (${label}): ${e.message}`, 'peringatan');
      if (!masihSiaran && (skrg.localizationCoba || 0) < 6) {
        const idx = Math.min(skrg.localizationCoba, JEDA_LOCALIZATION_MS.length - 1);
        jadwalLocalization(id, JEDA_LOCALIZATION_MS[idx], `ulang ke-${skrg.localizationCoba + 1}`);
      }
      return { ok: false, alasan: e.message };
    });
}

async function pasangSubtitleKeVod(id, { tungguMs = 0, maksCoba = 1, jedaMs = 0, segera = false, hanyaCek = false } = {}) {
  const s = siaran.get(id);
  if (!s) return;
  if (!s.autoSubtitle) return;
  if (!s.otomatis || !s.broadcastId || !s.channelId) {
    catat(id, 'Terjemahan judul & deskripsi tidak dapat dipasang: siaran ini memakai kunci RTMP manual (tanpa id video YouTube)', 'info');
    return;
  }

  const jalan = async () => {
    try {
      if (tungguMs) await new Promise(r => setTimeout(r, tungguMs));
      catat(id, 'Memasang terjemahan judul & deskripsi ke video…');
      const sub = require('./subtitle');

      const tracks = Array.isArray(s.subtitleTracksDipakai) && s.subtitleTracksDipakai.length
        ? s.subtitleTracksDipakai
        : require('./subtitle').susunNegara(s.judul || '', s.deskripsi || '').tracks;

      const h = await sub.pasangLokalizasi(s.channelId, s.broadcastId, {
        tracks,
        judul: s.judulDipakai || s.judul || '',
        deskripsi: s.deskripsiDipakai || '',
        bahasaUtama: (tracks[0] && tracks[0].bahasa) || 'id',
        maksCoba,
        jedaMs,
        hanyaCek,
        onProgres: (p) => catat(id, `Terjemahan judul & deskripsi: ${p}`, 'info')
      });

      if (h.ok && h.tersimpan) {
        s.localizationTerpasang = true;
        bersihkanJadwalLocalization(s);
        const daftar = (h.dipakai || []).map(x => `${x.nama} (${x.kode})`).join(', ');
        catat(id, `TERSIMPAN di YouTube: ${h.jumlah} bahasa${daftar ? ' — ' + daftar : ''}${h.sudahAda ? ' (sudah ada, tanpa update ekstra)' : ''}`, 'sukses');
        if (h.dilewati && h.dilewati.length) {
          catat(id, 'Dilewati: ' + h.dilewati.join('; '), 'info');
        }
      } else if (h.ok && h.sudahAda) {
        s.localizationTerpasang = true;
        bersihkanJadwalLocalization(s);
        catat(id, `TERSIMPAN di YouTube: kolom sudah ada (${h.jumlah} bahasa)`, 'sukses');
      } else {
        catat(id, 'Terjemahan belum TERSIMPAN di YouTube: ' + (h.alasan || 'tidak ada bukti baca ulang'), 'peringatan');
      }
      return h;
    } catch (e) {
      catat(id, 'Gagal memasang terjemahan judul & deskripsi: ' + e.message, 'peringatan');
      return { ok: false, alasan: e.message };
    }
  };
  // Saat dipanggil dari pembuatan live, tunggu hasilnya agar status UI akurat.
  // Pemanggilan lama juga tetap aman karena fungsi sekarang mengembalikan Promise.
  return jalan();
}

// ── Hentikan siaran ───────────────────────────────────────────────────
//  Kalau siaran dibuat OTOMATIS lewat API, sekalian akhiri broadcast di
//  YouTube (transition → complete) supaya tidak menggantung di dashboard.
function hentikanLive(id, opsi = {}) {
  const s = siaran.get(id);
  if (!s) throw new Error('Siaran tidak ditemukan: ' + id);
  s.autoUlang = false;
  s.status = 'dihentikan';
  s.selesai = new Date().toISOString();   // bekukan durasi di sini
  bersihkanJadwalLocalization(s);
  if (s.proses && !s.proses.killed) {
    try { s.proses.stdin.write('q'); } catch (_) {}
    setTimeout(() => {
      try { if (s.proses && !s.proses.killed) s.proses.kill('SIGKILL'); } catch (_) {}
    }, 3000);
  }
  catat(id, 'Permintaan berhenti diterima');

  // Akhiri siaran di YouTube (tidak menunggu, cukup dicatat di log)
  if (s.otomatis && s.broadcastId && s.channelId && opsi.akhiriYoutube !== false) {
    akhiriSiaran(s.channelId, s.broadcastId)
      .then(r => {
        catat(id, r.ok
          ? 'Siaran diakhiri di YouTube (status complete)'
          : 'Gagal mengakhiri siaran di YouTube: ' + r.alasan, r.ok ? 'sukses' : 'peringatan');
        // POIN 2 — setelah broadcast jadi VOD, barulah tag bisa menempel.
        // Dipasang di sini, lalu dibaca ulang sebagai bukti.
        if (r.ok) pasangMetadataSetelahSelesai(id);
        // Pasang ulang thumbnail setelah siaran jadi VOD.
        // YouTube sering mereset custom thumbnail saat siaran berakhir.
        if (r.ok) {
          // HEMAT: dulu 3x (segera, +8s, +25s) tanpa syarat. Sekarang satu kali,
          // plus satu cadangan yang hanya jalan bila yang pertama gagal.
          jadwalkanThumb(id, 'selesai', THUMB_SETELAH_SELESAI_MS, 'siaran dihentikan');
        }
      })
      .catch(() => {});
  } else if (s.tagsDipakai && s.tagsDipakai.length) {
    // Siaran dengan kunci RTMP manual (bukan otomatis) tetap dicoba
    // dipasang tag-nya kalau punya id video.
    catat(id, 'Tag tidak dapat dipasang: siaran ini memakai kunci RTMP manual (tanpa id video YouTube)', 'info');
  }
  if (s.autoSubtitle && !(s.otomatis && s.broadcastId && s.channelId)) {
    catat(id, 'Terjemahan judul & deskripsi tidak dapat dipasang: siaran ini memakai kunci RTMP manual (tanpa id video YouTube)', 'info');
  }
  return ringkas(id);
}

function hentikanSemua() {
  const hasil = [];
  for (const id of siaran.keys()) {
    try { hasil.push(hentikanLive(id)); } catch (_) {}
  }
  return hasil;
}

/**
 * Khusus live abadi: FFmpeg bisa terus mengirim walau broadcast di YouTube sudah
 * berakhir/dihapus. Bila begitu, hentikan supaya penjaga membuat yang baru.
 * Biaya 1 unit per panggilan. Galat API/jaringan TIDAK menghentikan siaran.
 */
async function periksaBroadcastAbadi(id) {
  const s = siaran.get(id);
  if (!s || !s.abadi || !s.otomatis || !s.broadcastId || s.status !== 'live') return false;
  try {
    const r = await require('./kredensial').fetchYt(s.channelId,
      `https://www.googleapis.com/youtube/v3/liveBroadcasts?part=status&id=${encodeURIComponent(s.broadcastId)}`,
      { method: 'GET' });
    if (!r || !Array.isArray(r.items)) return false;
    const st = r.items.length ? String((r.items[0].status && r.items[0].status.lifeCycleStatus) || '') : 'dihapus';
    if (!['complete', 'revoked', 'dihapus'].includes(st) || s.status !== 'live') return false;
    catat(id, `Broadcast di YouTube sudah ${st} — live abadi dibuat ulang`, 'peringatan');
    hentikanLive(id, { akhiriYoutube: false, alasan: 'broadcast ' + st });
    return true;
  } catch (_) { return false; }
}

// Status yang dianggap MASIH BERJALAN (tampil di "Siaran Aktif")
const STATUS_AKTIF = ['menyiapkan', 'menghubungkan', 'menyambung', 'live'];

/**
 * Siaran dianggap MASIH HIDUP kalau statusnya aktif, ATAU 'terputus' tetapi masih
 * akan disambung ulang otomatis (jeda backoff 5–60 detik). Tanpa ini, selama jeda itu
 * siaran terlihat "mati" → penjaga live abadi membuat live KEDUA, dan jadwal
 * menganggap siarannya selesai padahal sebentar lagi tersambung lagi.
 */
function siaranHidup(s) {
  if (!s) return false;
  if (STATUS_AKTIF.includes(s.status)) return true;
  return s.status === 'terputus' && s.autoUlang !== false &&
    (Number(s.putus) || 0) <= (Number(s.maksPutus) || 5);   // <= : percobaan terakhir masih menunggu
}

/** Durasi siaran dalam detik — berjalan saat aktif, beku setelah berakhir. */
function durasiDetik(s) {
  if (!s) return 0;
  const awal = s.mulaiMs || (s.mulai ? Date.parse(s.mulai) : Date.now());
  const akhir = s.selesai ? Date.parse(s.selesai) : Date.now();
  return Math.max(0, Math.floor((akhir - awal) / 1000));
}

function ringkas(id) {
  const s = siaran.get(id);
  if (!s) return null;
  const aktif = siaranHidup(s);
  return {
    id: s.id, judul: s.judul,
    judulDipakai: s.judulDipakai || '',
    // ── Nama channel: dikirim dengan KEDUA gaya penamaan ──────────────
    //  UI membaca `channelNama`, backend dulu mengirim `namaChannel`
    //  saja → nama channel tidak pernah muncul (hanya judul).
    namaChannel: s.namaChannel || '',
    channelNama: s.namaChannel || '',
    channelId: s.channelId || '',
    profil: s.profil,
    berkas: s.namaBerkas, sumber: s.sumber,
    status: s.status, modeDiminta: s.modeDiminta, modeDipakai: s.modeDipakai,
    info: s.info, mulai: s.mulai, selesai: s.selesai || '',
    // POIN 4 — durasi rencana + rentang acak yang dipakai siaran ini
    durasiRencana: s.durasiMenit || 0,
    durasiRencanaDetik: s.durasiDetikSisa || 0,
    durasiRencanaTotal: s.durasiTotalDetik || ((s.durasiMenit || 0) * 60),
    durasiMin: s.durasiMin || 0,
    durasiMax: s.durasiMax || 0,
    durasiAcak: !!s.durasiAcak,
    // ── Durasi: dulu TIDAK PERNAH dikirim → UI selalu menampilkan "0s" ──
    durasiDetik: durasiDetik(s),
    aktif,
    abadi: !!s.abadi,
    otomatis: !!s.otomatis,
    // POIN 5 — auto subtitle
    autoSubtitle: !!s.autoSubtitle,
    subtitleBerkas: s.subtitleBerkas || '',
    orientasi: (s.info && s.info.orientasi) || '',
    kategoriId: s.kategoriId || '10',
    fps: s.fps, bitrate: s.bitrate, speed: s.speed, waktuProses: s.waktuProses,
    frame: s.frame, dropFrame: s.dropFrame, putus: s.putus,
    unduhPersen: s.unduhPersen || 0,
    galat: s.galat, galatTerakhir: samarkanKunci(s.galatTerakhir),
    riwayat: s.riwayat.slice(-40)
  };
}

/**
 * Daftar siaran. `opsi.aktif === true` → hanya yang masih berjalan
 * (dipakai kartu "Siaran Aktif" supaya siaran yang sudah berhenti tidak
 * menggantung di sana). `opsi.selesai === true` → hanya yang berakhir.
 */
function daftarLive(opsi = {}) {
  let semua = Array.from(siaran.values()).map(s => ringkas(s.id)).filter(Boolean);
  if (opsi.aktif === true) semua = semua.filter(s => s.aktif);
  if (opsi.selesai === true) semua = semua.filter(s => !s.aktif);
  if (opsi.channelId) semua = semua.filter(s => s.channelId === opsi.channelId);
  if (opsi.batas) semua = semua.slice(0, Number(opsi.batas));
  return semua.sort((a, b) => (a.mulai < b.mulai ? 1 : -1));
}

/** Buang catatan siaran yang sudah lama berakhir dari memori. */
function bersihkanRiwayat(maksMenit = 180) {
  const batas = Date.now() - maksMenit * 60000;
  for (const [id, s] of siaran.entries()) {
    if (siaranHidup(s)) continue;
    const akhir = s.selesai ? Date.parse(s.selesai) : (s.mulaiMs || 0);
    if (akhir && akhir < batas) siaran.delete(id);
  }
}

function statistik() {
  const semua = Array.from(siaran.values());
  return {
    total: semua.length,
    live: semua.filter(s => s.status === 'live').length,
    aktif: semua.filter(s => ['live', 'menghubungkan', 'menyambung', 'menyiapkan'].includes(s.status)).length,
    copy: semua.filter(s => s.modeDipakai === 'copy').length,
    encode: semua.filter(s => s.modeDipakai === 'encode').length,
    gagal: semua.filter(s => ['gagal', 'terputus'].includes(s.status)).length,
    ffmpeg: ffmpegPath, ffmpegAda: ffmpegAda(), ffprobeAda: ffprobeAda()
  };
}

function riwayat(id) {
  const s = siaran.get(id);
  if (!s) throw new Error('Siaran tidak ditemukan: ' + id);
  return { id, judul: s.judul, riwayat: s.riwayat, stderr: s.stderr.slice(-4000) };
}

module.exports = {
  setFFmpegPaths, getFFmpegPath, getFFprobePath, ffmpegAda, ffprobeAda, infoAlat,
  periksaSumber, bangunArgumen, mulaiLive, hentikanLive, hentikanSemua,
  opsiMauVertikal, opsiOriginal, sumberSudahVertikal, perluPaksaVertikal,
  hitungDurasi,
  siapkanSiaranOtomatis, akhiriSiaran,
  // POIN 2 (tags): dipakai uji & bisa dipanggil ulang manual dari rute.
  terapkanMetadataVideo, pasangTagKeVod,
  // POIN 5 — subtitle judul & deskripsi (dipakai rute & uji)
  pasangSubtitleKeVod,
  daftarLive, statistik, riwayat, siaran, periksaBroadcastAbadi,
  durasiDetik, bersihkanRiwayat, STATUS_AKTIF, siaranHidup,
  // `galatMematikan` diekspor supaya uji bisa memastikan pesan galat nyata
  // dari FFmpeg benar-benar dikenali (tanpa harus membuat siaran sungguhan).
  galatMematikan,
  // `ringkas` diekspor supaya uji & modul jadwal bisa membaca satu catatan
  // siaran tanpa harus memanggil seluruh daftar.
  ringkas
};
