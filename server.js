#!/usr/bin/env node
// ═══════════════════════════════════════════
//  YTmads Studio — SERVER WEB (VPS)
//
//  Versi web dari YTmads Studio. Mesin di dalamnya SAMA dengan versi
//  desktop/browser: channel, analytic, live streaming, antrean, jadwal,
//  spintax, sampul, subtitle. Yang berbeda hanya cara membukanya —
//  lewat browser di PC maupun HP, bukan aplikasi desktop.
//
//  Cara pakai:
//    node server.js                 → port dari config.json (bawaan 7610)
//    node server.js --port 7610     → tentukan port
//    node server.js --data /data    → tentukan folder data
//
//  Seluruh data (database, live-assets, logs, unggahan) tersimpan di
//  folder project ini, jadi gampang di-backup.
//
//  Keamanan: panel dikunci kata sandi (src/inti/panel.js). Sandi diatur
//  dari menu Settings → Keamanan Panel.
// ═══════════════════════════════════════════
'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const cors = require('cors');

const AKAR_APP = __dirname;   // folder berisi src/, node_modules/
const pkg = require(path.join(AKAR_APP, 'package.json'));

// ── Argumen ────────────────────────────────────────────────────────────
function ambilArg(nama) {
  const i = process.argv.indexOf('--' + nama);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : null;
}
const adaArg = (nama) => process.argv.includes('--' + nama);

// Port: argumen --port → variabel lingkungan → config.json → bawaan
const panel = require('./src/inti/panel');
const oauthSesi = require('./src/inti/oauth-sesi');
const PORT = Number(ambilArg('port') || process.env.YTMADS_PORT || panel.bacaKonfig().port || 7620);

// ── Lokasi data: se-folder peluncur (portable) ─────────────────────────
function tentukanAkarPortable() {
  if (process.env.YTMADS_HOME) return path.resolve(process.env.YTMADS_HOME);
  // Kalau app ada di <folder>/app/, maka folder portable = induknya
  if (path.basename(AKAR_APP).toLowerCase() === 'app') return path.dirname(AKAR_APP);
  return AKAR_APP;
}

const akarPortable = tentukanAkarPortable();
const dataDir = path.resolve(ambilArg('data') || process.env.YTMADS_DATA || path.join(akarPortable, 'data'));
const liveAssetsDir = path.join(akarPortable, 'live-assets');
const logsDir = path.join(akarPortable, 'logs');

[dataDir, liveAssetsDir, logsDir].forEach(d => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

// ── Catat ke berkas log di folder portable ─────────────────────────────
const aliranLog = fs.createWriteStream(path.join(logsDir, 'ytmads-server.log'), { flags: 'a' });
const logAsli = console.log.bind(console);
const errAsli = console.error.bind(console);
function capWaktu() { return new Date().toISOString(); }
console.log = (...a) => { const s = a.join(' '); logAsli(s); try { aliranLog.write(`[${capWaktu()}] ${s}\n`); } catch (_) {} };
console.error = (...a) => { const s = a.join(' '); errAsli(s); try { aliranLog.write(`[${capWaktu()}] ERROR ${s}\n`); } catch (_) {} };

// ── Modul aplikasi ─────────────────────────────────────────────────────
const { initDB, saveDB, getDB } = require('./src/inti/db');
const { setFFmpegPaths, getFFmpegPath, getFFprobePath } = require('./src/inti/queue');
const apiRoutes = require('./src/rute/index');
const studioRoutes = require('./src/rute/studio');
// Versi WEB: rute khusus web + gerbang kata sandi panel
const webRoutes = require('./src/rute/web');

// Modul Studio (profil Chrome, live copy, analytic, log, cache aset)
const profil = require('./src/inti/profil');
const liveMod = require('./src/inti/live');
const gdrive = require('./src/inti/gdrive');
const logbuf = require('./src/inti/logbuf');

// ── Panggilan balik OAuth (alur redirect di browser) ───────────────────
const pendingOAuth = new Map();

const halamanSederhana = (judul, pesan, warna) => `<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8"><title>${judul}</title></head>
<body style="background:#141422;color:#e2e8f0;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
  <div style="text-align:center;padding:32px;max-width:560px">
    <h2 style="color:${warna};margin:0 0 12px">${judul}</h2>
    <p style="margin:0 0 8px">${pesan}</p>
    <p style="color:#64748b;margin:0">Tab ini boleh ditutup.</p>
  </div>
</body></html>`;

// ── Server ─────────────────────────────────────────────────────────────
const app = express();
app.use(cors());

// ══ VERSI WEB: gerbang kata sandi (paling awal) ══════════════════════
//  Dipasang SEBELUM pengurai badan supaya permintaan /api yang belum
//  masuk ditolak lebih dulu — tidak ada badan permintaan yang diurai
//  (dan dihuni memori) untuk tamu yang belum terverifikasi.
//  Berkas statis tetap bebas: halaman masuk butuh memuatnya.
app.use(panel.gerbang);

// ── Pengurai badan permintaan ─────────────────────────────────────────
//  Rute unggah menerima ISI MENTAH berkas (bukan JSON/form), jadi ia
//  harus dilewati. Tanpa ini, seluruh isi video "dimakan" pengurai dan
//  unggahan selalu berakhir dengan pesan "Berkas kosong".
const lewatiUnggah = (req) => req.path !== '/api/web/unggah';
//  PENTING: `type` harus tetap memeriksa Content-Type. Sebelumnya fungsi ini
//  mengembalikan true untuk SEMUA permintaan selain unggah, sehingga body
//  non-JSON (mis. form "submit-url=..." dari bot/pemindai, atau text/plain)
//  tetap dipaksa lewat JSON.parse dan memicu SyntaxError.
const bukanUnggah = (req) => req.path !== '/api/web/unggah';
const jsonParser = express.json({ limit: '100mb' });
const formParser = express.urlencoded({ extended: true, limit: '100mb' });
app.use((req, res, next) => (bukanUnggah(req) ? jsonParser(req, res, next) : next()));
app.use((req, res, next) => (bukanUnggah(req) ? formParser(req, res, next) : next()));

// Halaman redirect OAuth (Google kembali ke sini)
app.get('/auth/callback', (req, res) => {
  const { code, state, error } = req.query;
  if (error) {
    res.send(halamanSederhana('Otorisasi Gagal', String(error), '#ef4444'));
    if (state && pendingOAuth.has(state)) { pendingOAuth.get(state)({ error: String(error) }); pendingOAuth.delete(state); }
    return;
  }
  if (code) {
    res.send(halamanSederhana('&#10003; Berhasil Terhubung', 'Akun YouTube sudah tersambung ke YTmads.', '#22c55e'));
    if (state && pendingOAuth.has(state)) { pendingOAuth.get(state)({ code }); pendingOAuth.delete(state); }
  } else {
    res.send(halamanSederhana('Menunggu...', 'Belum ada kode otorisasi.', '#eab308'));
  }
});

// ── Halaman redirect OAuth mode "otomatis" ────────────────────────────
//  Google kembali ke sini setelah user menyetujui izin. Rute ini WAJIB
//  publik (tanpa sandi panel) karena Google tidak bisa mengirim cookie
//  panel. Gerbang sandi hanya menjaga jalur /api/, jadi rute ini lolos
//  dengan sendirinya.
//
//  Bedanya dengan /auth/callback di atas: rute ini memakai redirect URI
//  publik (https://<domain>/oauth2callback), sehingga alur login bekerja
//  walau browser user berada di PC lain — bukan hanya di mesin server.
//  Daftarkan URL ini di Google Cloud (OAuth client tipe Web application).
app.get('/oauth2callback', async (req, res) => {
  const { code, state, error, error_description } = req.query;

  if (error) {
    oauthSesi.gagal(state, error_description || error);
    return res.send(halamanSederhana(
      'Otorisasi Gagal',
      `Google menolak permintaan ini: <b>${String(error_description || error)}</b><br><br>
       Buka panel YTmads lagi lalu ulangi <b>Login Google</b>.`,
      '#ef4444'));
  }

  if (!code) {
    return res.send(halamanSederhana('Menunggu...', 'Belum ada kode otorisasi.', '#eab308'));
  }

  try {
    const hasil = await oauthSesi.selesaikan(state, code);
    const nama = hasil.youtubeChannel ? hasil.youtubeChannel.name : '';
    return res.send(halamanSederhana(
      '&#10003; Berhasil Terhubung',
      `Channel <b>${hasil.channel}</b> sudah tersambung ke Google${nama ? ' sebagai <b>' + nama + '</b>' : ''}.
       <br><br>Silakan kembali ke panel YTmads — jendela login di sana akan menutup sendiri.`,
      '#22c55e'));
  } catch (e) {
    // Catat kegagalan ke sesi supaya panel yang sedang menunggu (polling)
    // ikut menampilkan sebabnya, bukan menggantung "Menunggu…".
    oauthSesi.gagal(state, e.message);
    return res.send(halamanSederhana(
      'Gagal Menyambungkan',
      `${String(e.message)}<br><br>Buka panel YTmads lagi lalu ulangi <b>Login Google</b>.`,
      '#ef4444'));
  }
});

// ══ VERSI WEB: rute khusus web ═══════════════════════════════════════
//  (Gerbang kata sandinya sudah dipasang di atas, sebelum pengurai badan.)
app.use('/api/web', webRoutes);

// Antarmuka (renderer) dilayani sebagai berkas statis
app.use(express.static(path.join(__dirname, 'src', 'web'), {
  etag: true,
  lastModified: true,
  setHeaders(res) {
    // Selalu validasi ulang: cegah Chrome memakai UI/js versi lama setelah update
    res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
  }
}));
app.use('/live-assets', express.static(liveAssetsDir));

// API
app.use('/api', apiRoutes);
app.use('/api/studio', studioRoutes);

// Penanganan galat pengurai badan: JSON rusak => 400 bersih, bukan stack trace
app.use((err, req, res, next) => {
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError) && err.status === 400) {
    return res.status(400).json({ ok: false, error: 'Body permintaan bukan JSON yang valid' });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ ok: false, error: 'Body permintaan terlalu besar' });
  }
  next(err);
});

// Info dasar — dipakai halaman untuk menampilkan mode berjalan
app.get('/api/mode', (req, res) => {
  res.json({
    mode: 'browser',
    versi: pkg.version,
    dataDir,
    liveAssetsDir,
    logsDir,
    akarPortable,
    ffmpeg: getFFmpegPath ? getFFmpegPath() : null,
    ffprobe: getFFprobePath ? getFFprobePath() : null
  });
});

// Kembalikan ke antarmuka untuk rute yang tidak dikenal
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/auth/')) return next();
  res.sendFile(path.join(__dirname, 'src', 'web', 'index.html'));
});

// ── Deteksi FFmpeg: folder aplikasi dulu, lalu PATH sistem ─────────────
function periksaFFmpeg() {
  const biner = require('./src/inti/biner');
  const ff = getFFmpegPath ? getFFmpegPath() : null;
  if (ff && (ff.includes(path.sep) || ff.includes('/'))) {
    // Label sumber ditentukan dari lokasi sebenarnya, bukan diasumsikan
    // "folder aplikasi" — dulu label ini selalu salah saat ffmpeg dipakai
    // dari PATH sistem (mis. /usr/bin/ffmpeg).
    const didalamAplikasi = path.resolve(ff).startsWith(path.resolve(AKAR_APP) + path.sep);
    return {
      ada: biner.bisaJalankan(ff),
      path: ff,
      sumber: didalamAplikasi ? 'folder aplikasi' : 'PATH sistem',
      versi: biner.versiBiner(ff) || ''
    };
  }
  // Cari di PATH sistem
  const namaF = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  for (const f of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const k = path.join(f, namaF);
    try { if (fs.existsSync(k) && biner.bisaJalankan(k)) return { ada: true, path: k, sumber: 'PATH sistem', versi: biner.versiBiner(k) || '' }; } catch (_) {}
  }
  return { ada: false, path: null, sumber: null, versi: '' };
}

// ── Jalankan ───────────────────────────────────────────────────────────
async function jalankan() {
  // Pasang penangkap galat global LEBIH DULU, sebelum apa pun dijalankan,
  // supaya galat pada tahap pembukaan aplikasi pun tetap tercatat dan
  // tidak membuat aplikasi tertutup tanpa pesan.
  pasangPenangkapGalat();
  console.log('═══════════════════════════════════════════');
  console.log(`  YTmads STUDIO v${pkg.version} — mode browser (tanpa Electron)`);
  console.log('═══════════════════════════════════════════');
  console.log('  Folder portable :', akarPortable);
  console.log('  Folder data     :', dataDir);
  console.log('  Live assets     :', liveAssetsDir);
  console.log('  Log             :', path.join(logsDir, 'ytmads-server.log'));

  // Cari FFmpeg di folder yang sama dengan peluncur
  setFFmpegPaths(AKAR_APP);
  liveMod.setFFmpegPaths(AKAR_APP);
  const ff = periksaFFmpeg();
  if (ff.ada) {
    console.log('  FFmpeg          :', ff.path, `(${ff.sumber}${ff.versi ? ', v' + ff.versi : ''})`);
  } else {
    console.log('  FFmpeg          : TIDAK DITEMUKAN — letakkan ffmpeg.exe & ffprobe.exe di:');
    console.log('                    ' + akarPortable);
  }

  // ── POIN 8: status ffmpeg & ffprobe untuk MESIN LIVE ────────────────
  //  ffprobe dipakai untuk memeriksa kelayakan berkas sumber. Kalau ia
  //  tidak bisa dijalankan, siaran otomatis jatuh ke encode ulang (berat)
  //  padahal video CBR justru bisa di-copy. Jadi statusnya ditampilkan
  //  terang-terangan di sini, bukan disembunyikan.
  try {
    const alat = liveMod.infoAlat();
    const biner = require('./src/inti/biner');
    console.log('  FFprobe (live)  :', alat.ffprobe, `(${biner.ringkas(alat.ffprobe)})`);
    console.log('  FFmpeg (live)   :', alat.ffmpeg, `(${biner.ringkas(alat.ffmpeg)})`);
    if (!alat.ffprobeOk) {
      console.log('  PERHATIAN       : ffprobe TIDAK BISA DIJALANKAN → kelayakan berkas');
      console.log('                    tidak dapat diperiksa dan siaran akan di-encode ulang');
      console.log('                    (lebih berat). Ganti berkas ffprobe di folder aplikasi.');
    } else if (!alat.ffmpegOk) {
      console.log('  PERHATIAN       : ffmpeg TIDAK BISA DIJALANKAN → siaran tidak akan berjalan.');
    }
    logbuf.info('aplikasi', `Alat: ffmpeg=${biner.ringkas(alat.ffmpeg)} ffprobe=${biner.ringkas(alat.ffprobe)}`, akarPortable);
  } catch (_) {}

  // Modul Studio memakai folder portable yang sama (pola TernakYoutubeManagement)
  profil.setAkar(akarPortable);
  gdrive.setAkar(akarPortable);
  logbuf.setAkar(akarPortable);
  // POIN 5 — berkas subtitle (judul & deskripsi) disimpan se-folder aplikasi
  require('./src/inti/subtitle').setAkar(akarPortable);
  logbuf.pasangPengait();          // log mulai terekam SEJAK aplikasi dibuka
  logbuf.info('aplikasi', `YTmads Studio v${pkg.version} dibuka`, akarPortable);
  console.log('  Profil Chrome   :', profil.akarProfil());
  console.log('  Cache aset      :', gdrive.akarCache());
  console.log('  Log aplikasi    :', logbuf.berkasLog());

  // Database (membuat schema lengkap bila belum ada)
  await initDB(dataDir);
  const db = getDB();
  console.log('  Database        :', path.join(dataDir, 'ytmads.sqlite'));
  console.log('  Lisensi         : DISABLED — login account only');

  // ── Penambal: channel lama yang belum punya profil Chrome ────────────
  //  Dulu POST /api/channels hanya menulis tabel `channels`, jadi channel
  //  yang dibuat sebelum perbaikan tidak punya profil. Sekali dijalankan
  //  saat aplikasi dibuka: setiap channel tanpa profil dibuatkan profil
  //  (1 channel = 1 profil) supaya menu Channel tidak menampilkan channel
  //  "tanpa profil" selamanya.
  const tambalProfilChannel = () => {
    try {
      const db = getDB();
      const pr = require('./src/inti/profil');
      const rs = db.exec(`SELECT c.id, c.name FROM channels c
        WHERE NOT EXISTS (SELECT 1 FROM chrome_profiles p WHERE p.channel_id = c.id)`);
      const baris = (rs.length && rs[0].values) || [];
      let dibuat = 0;
      for (const v of baris) {
        const chId = v[0], namaCh = v[1] || v[0];
        try {
          const p = pr.buatProfil({ nama: namaCh, label: namaCh, channelId: chId });
          // Skema chrome_profiles: `slug` adalah PRIMARY KEY, tanpa kolom id.
          db.run(`INSERT OR REPLACE INTO chrome_profiles
            (slug, nama, label, catatan, start_url, user_agent, proxy, debug_port, channel_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [p.slug, p.nama, p.label || p.nama, p.catatan || '',
              p.startUrl, p.userAgent || '', p.proxy || '', p.debugPort, chId]);
          dibuat++;
        } catch (e) {
          logbuf.ingat('profil', `Gagal membuat profil untuk channel "${namaCh}": ${e.message}`);
        }
      }
      if (dibuat) {
        saveDB();
        logbuf.sukses('profil', `Penambal profil: ${dibuat} profil Chrome dibuat untuk channel lama`);
      }
    } catch (e) {
      logbuf.ingat('profil', 'Penambal profil channel gagal: ' + e.message);
    }
  };
  setTimeout(tambalProfilChannel, 3000).unref?.();

  // ── Penambal: User Agent permanen untuk profil lama ──────────────────
  //  Permintaan user: UA yang sudah di-set tidak boleh gonta-ganti. Profil
  //  yang dibuat sebelum fitur ini belum punya UA sama sekali → diisi SEKALI
  //  (deterministik dari slug) lalu dikunci. Profil yang sudah punya UA
  //  TIDAK disentuh, jadi nilainya tidak pernah berubah.
  const tambalUA = () => {
    try {
      const pr = require('./src/inti/profil');
      let diisi = 0;
      for (const p of pr.daftarProfil()) {
        if (p.userAgent) continue;
        try { if (pr.pastikanUA(p.slug)) diisi++; } catch (_) {}
      }
      if (diisi) logbuf.sukses('profil', `Penambal User Agent: ${diisi} profil dikunci UA-nya`);
    } catch (e) {
      logbuf.ingat('profil', 'Penambal User Agent gagal: ' + e.message);
    }
  };
  setTimeout(tambalUA, 4000).unref?.();

  // Token OAuth: penyegaran otomatis di latar ("token unlimited")
  //  Access token Google hanya berlaku 1 jam → diperbarui tiap 45 menit
  //  selama aplikasi hidup, jadi login cukup SEKALI.
  //
  //  Permintaan user: "untuk auto refresh token apakah sudah ada? agar hidup
  //  24 jam dan token aman". YA — sudah ada sejak awal, dan sekarang
  //  diperkuat dengan tiga lapis:
  //
  //   1) Penyegar berkala 45 menit (jeda aman 15 menit sebelum token 1 jam
  //      benar-benar kedaluwarsa).
  //   2) PERCOBAAN ULANG: kalau satu kali penyegaran gagal (jaringan putus,
  //      Google sedang galat), jadwalkan ulang dalam 5 menit — jangan
  //      menunggu 45 menit penuh dengan token yang sudah mati.
  //   3) Penyegaran SEBELUM PAKAI: setiap panggilan API (tokenAkses) otomatis
  //      menyegarkan token lebih dulu kalau sisanya < 5 menit (AMBANG_SEGAR_MS).
  //      Jadi siaran yang dijadwalkan tepat saat token mau habis pun aman.
  //
  //  Catatan penting soal siaran panjang: pengiriman video ke YouTube lewat
  //  RTMP TIDAK memakai token OAuth sama sekali. Token hanya dipakai untuk
  //  panggilan API (buat siaran, pasang sampul, akhiri siaran, tarik
  //  analytic). Jadi siaran 24 jam tidak akan terputus karena token
  //  kedaluwarsa — yang bisa terganggu hanyalah perintah API di sekitarnya,
  //  dan itulah yang ditutup oleh tiga lapis di atas.
  const tokenMod = require('./src/inti/token');
  const JEDA_SEGAR_MS = 45 * 60 * 1000;   // normal
  const JEDA_ULANG_MS = 5 * 60 * 1000;    // kalau gagal, coba lagi cepat
  let timerSegar = null;
  const segarkanToken = async () => {
    let gagal = 0, total = 0;
    try {
      const hasil = await tokenMod.segarkanSemua();
      total = hasil.length;
      gagal = hasil.filter(h => !h.ok).length;
      if (total && !gagal) {
        logbuf.sukses('token', `${total} token diperbarui otomatis (berlaku 1 jam ke depan)`);
      } else if (gagal) {
        logbuf.ingat('token', `${gagal}/${total} token gagal diperbarui — dicoba lagi dalam 5 menit`);
      }
    } catch (e) {
      gagal = 1;
      logbuf.ingat('token', 'Penyegaran token gagal: ' + e.message + ' — dicoba lagi dalam 5 menit');
    } finally {
      // Jadwalkan ulang: cepat kalau gagal, normal kalau berhasil.
      // Pola "setTimeout yang menjadwalkan dirinya sendiri" dipakai supaya
      // jeda bisa berubah tanpa menumpuk beberapa setInterval sekaligus.
      if (timerSegar) clearTimeout(timerSegar);
      timerSegar = setTimeout(segarkanToken, gagal ? JEDA_ULANG_MS : JEDA_SEGAR_MS);
      timerSegar.unref?.();
    }
  };
  setTimeout(segarkanToken, 20000).unref?.();   // 20 detik setelah aplikasi dibuka

  // ── Analytic: refresh otomatis tiap 00:00 WIB ────────────────────────
  //  Permintaan user: "refresh data analytic setiap hari jam 00.00 WIB agar
  //  token awet". Penjadwal memakai waktu WIB (UTC+7) dan menghitung ulang
  //  jeda setiap kali selesai, jadi tidak melenceng walau app dibiarkan
  //  terbuka berhari-hari. Menarik analytic lebih sering justru membuat
  //  access token cepat kedaluwarsa dan kuota API habis — karena itu
  //  dijalankan SEKALI sehari saja.
  const analyticMod = require('./src/inti/analytic');
  const jalankanAnalytic = async () => {
    try {
      const jd = analyticMod.jadwalInfo();
      if (!jd.aktif) return;
      logbuf.info('analytic', 'Refresh analytic harian dimulai (00:00 WIB)…');
      const hasil = await analyticMod.refreshSemua();
      logbuf.sukses('analytic', `Refresh harian selesai: ${hasil.berhasil}/${hasil.total} channel`);
    } catch (e) {
      logbuf.galat('analytic', 'Refresh harian gagal: ' + e.message);
    }
  };
  const aturTimerAnalytic = () => {
    const jd = analyticMod.jadwalInfo();
    if (!jd.aktif) return;
    const ms = analyticMod.msSampaiTengahMalamWIB();
    setTimeout(async () => {
      await jalankanAnalytic();
      aturTimerAnalytic();   // hitung ulang untuk hari berikutnya
    }, ms).unref?.();
  };
  setTimeout(aturTimerAnalytic, 8000).unref?.();

  // ── Jadwal siaran otomatis start/stop (item 5) ───────────────────────
  //  Permintaan user: "tambahkan sistem jadwal start dan stop otomatis
  //  sesuai mau durasi berapa". Penjadwal memeriksa tiap 20 detik: jadwal
  //  yang jatuh tempo → mulaiLive(); yang durasinya habis → hentikanLive().
  try {
    const jadwalMod = require('./src/inti/jadwal');
    jadwalMod.mulaiPenjadwal(5000);
    // Jika sebelumnya user sudah menekan START, lanjutkan otomatis
    // supaya jadwal harian tetap jalan setiap hari meski server/restart.
    const resumed = jadwalMod.resumePenjadwalJikaAktif();
    if (resumed) {
      logbuf.info('jadwal', 'Scheduler di-resume dari status tersimpan — akan ngelive sesuai jadwal setiap hari');
    } else {
      logbuf.info('jadwal', 'Mesin penjadwal siap dalam keadaan STOP — menunggu tombol START dari user; tidak ada live otomatis saat aplikasi baru dibuka');
    }
  } catch (e) {
    logbuf.galat('jadwal', 'Penjadwal gagal dinyalakan: ' + e.message);
  }

  const server = http.createServer(app);

  // ══ VERSI WEB: dengarkan seluruh antarmuka jaringan ═══════════════════
  //  Versi desktop mengikat 127.0.0.1 (hanya komputer sendiri). Versi web
  //  harus bisa dibuka dari HP / PC lain, jadi mengikat 0.0.0.0. Alamat &
  //  port bisa diubah lewat config.json atau variabel YTMADS_HOST/YTMADS_PORT.
  const KONF = panel.bacaKonfig();
  const HOST = process.env.YTMADS_HOST || KONF.host || '0.0.0.0';
  const PORT_AKHIR = Number(process.env.YTMADS_PORT || KONF.port || PORT);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT_AKHIR, HOST, resolve);
  });

  const url = `http://127.0.0.1:${PORT_AKHIR}`;
  console.log('───────────────────────────────────────────');
  console.log('  Antarmuka siap di:', url);
  console.log(`  Dengarkan        : ${HOST}:${PORT_AKHIR}`);
  if (HOST === '0.0.0.0') {
    const os = require('os');
    for (const nama of Object.keys(os.networkInterfaces())) {
      for (const ni of os.networkInterfaces()[nama] || []) {
        if (ni.family === 'IPv4' && !ni.internal) {
          console.log(`  Dari HP/PC lain  : http://${ni.address}:${PORT_AKHIR}`);
        }
      }
    }
  }
  console.log('  Panel login      : username=ponco / password=ponco999 (password disimpan sebagai hash)');
  console.log('  Tekan Ctrl+C untuk berhenti.');
  console.log('═══════════════════════════════════════════');

  const tutup = () => {
    console.log('\n[Server] Menghentikan… menyimpan database.');
    try { saveDB(); } catch (_) {}
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000);
  };
  process.on('SIGINT', tutup);
  process.on('SIGTERM', tutup);

  return { server, url };
}

// ══ PENANGKAP GALAT GLOBAL ═══════════════════════════════════════════
//  Sejak Node 15, satu promise yang gagal TANPA penangkap akan langsung
//  MEMATIKAN proses — aplikasi tertutup sendiri di tengah siaran tanpa
//  pesan yang jelas. Selama ini aplikasi tidak punya penangkap global
//  sama sekali. Dengan penangkap di bawah, galat tetap dicatat ke log
//  (dan ke berkas log), tetapi aplikasi tetap hidup dan siaran lanjut.
//
//  Catatan: proses TIDAK dipaksa keluar. Untuk galat tak terduga,
//  melanjutkan jauh lebih baik daripada mematikan siaran yang sedang
//  berjalan. Galat tetap tercatat lengkap supaya bisa ditelusuri.
let penangkapDipasang = false;
function pasangPenangkapGalat() {
  if (penangkapDipasang) return;
  penangkapDipasang = true;

  const catatGalat = (jenis, e) => {
    const pesan = (e && (e.stack || e.message)) || String(e);
    const baris = `[GALAT ${jenis}] ${pesan}`;
    try { console.error(baris); } catch (_) {}
    try { logbuf.galat('server', `${jenis}: ${pesan.split('\n')[0]}`); } catch (_) {}
    try { fs.appendFileSync(path.join(logsDir, 'galat-global.log'), `[${new Date().toISOString()}] ${baris}\n`); } catch (_) {}
  };

  process.on('unhandledRejection', (alasan) => catatGalat('promise-tak-tertangani', alasan));
  process.on('uncaughtException', (e) => {
    catatGalat('exception-tak-tertangani', e);
    // Galat sintaks/kehabisan memori tidak bisa dilanjutkan dengan aman —
    // simpan database lebih dulu baru keluar, supaya data tidak hilang.
    if (e instanceof SyntaxError || (e && e.code === 'ERR_OUT_OF_MEMORY')) {
      try { saveDB(); } catch (_) {}
      process.exit(1);
    }
  });
}

module.exports = { jalankan, app, PORT, akarPortable, dataDir, liveAssetsDir, logsDir, pasangPenangkapGalat };

// Dijalankan langsung (bukan di-require peluncur)
if (require.main === module) {
  jalankan()
    .then(async ({ url }) => {
      if (adaArg('buka')) {
        const { bukaBrowser } = require('./src/inti/oauth-headless');
        await bukaBrowser(url);
      }
    })
    .catch(e => {
      console.error('Gagal menjalankan server:', e);
      process.exit(1);
    });
}
