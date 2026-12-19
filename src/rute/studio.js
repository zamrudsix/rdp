// ═══════════════════════════════════════════════════════════
//  YTmads Studio — RUTE API
//
//  Semua fitur baru Studio dikumpulkan di berkas ini supaya
//  rute lama (queue/channel versi lama) tetap utuh:
//
//    /api/studio/profiles   → kelola profil Chrome (1 channel 1 profil)
//    /api/studio/live       → mesin live mode COPY (tanpa encode ulang)
//    /api/studio/analytic   → analytic banyak channel
//    /api/studio/logs       → log aplikasi (sejak app dibuka)
//    /api/studio/settings   → pengaturan aplikasi
//    /api/studio/license    → lisensi online + kunci device
// ═══════════════════════════════════════════════════════════
'use strict';

const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const db = require('../inti/db');
const profil = require('../inti/profil');
const live = require('../inti/live');
const analytic = require('../inti/analytic');
const logbuf = require('../inti/logbuf');
const gdrive = require('../inti/gdrive');
const { telusuri, periksaBerkas } = require('../inti/files');
const lisensi = require('../inti/license');
const sistem = require('../inti/sistem');
const kategoriMod = require('../inti/kategori');
const jadwalMod = require('../inti/jadwal');

// Token pratinjau thumbnail. Browser tidak boleh menerima path file server
// secara langsung; endpoint /thumbnail/preview hanya membuka file yang
// sebelumnya sudah lolos pemeriksaan pilihThumbnail().
const thumbnailPreview = new Map();
function simpanPreviewThumbnail(jalur) {
  const token = crypto.randomBytes(18).toString('hex');
  thumbnailPreview.set(token, { jalur, sampai: Date.now() + 30 * 60 * 1000 });
  return '/api/studio/thumbnail/preview/' + token;
}
function ambilPreviewThumbnail(token) {
  const x = thumbnailPreview.get(String(token || ''));
  if (!x) return null;
  if (x.sampai < Date.now()) { thumbnailPreview.delete(String(token)); return null; }
  return x.jalur;
}

// Pembungkus async supaya galat tidak membuat server diam
const bungkus = (fn) => (req, res) => Promise.resolve(fn(req, res))
  .catch(e => {
    logbuf.galat('api', `${req.method} ${req.path} → ${e.message}`);
    if (!res.headersSent) res.status(500).json({ ok: false, error: e.message });
  });

// ═══════════════════════════════════════════
//  KINERJA SISTEM (CPU / RAM / DISK) — untuk indikator Dasbor
// ═══════════════════════════════════════════
router.get('/sistem', (req, res) => {
  try {
    res.json({ ok: true, ...sistem.snapshot(profil.akarAplikasi()) });
  } catch (e) {
    logbuf.galat('sistem', `gagal baca beban sistem: ${e.message}`);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ═══════════════════════════════════════════
//  INFO & PENGATURAN
// ═══════════════════════════════════════════
router.get('/info', (req, res) => {
  res.json({
    ok: true,
    aplikasi: 'YTmads Studio',
    versi: require('../../package.json').version,
    folder: {
      aplikasi: profil.akarAplikasi(),
      profil: profil.akarProfil(),
      cache: gdrive.infoCache(),
      log: logbuf.berkasLog(),
      logFolder: logbuf.folderLog()
    },
    ffmpeg: { path: live.getFFmpegPath(), ada: live.ffmpegAda(), ffprobeAda: live.ffprobeAda() },
    chrome: profil.cariChrome(),
    device: lisensi.getDeviceId()
  });
});

// ── Pengaturan (tabel settings) ───────────────────────────────────────
const BAWAAN = {
  tema: 'gelap-premium',
  modeLiveBawaan: 'copy',
  ulangOtomatis: '1',
  maksSambungUlang: '5',
  verifikasiOtomatis: '1',
  intervalVerifikasiJam: '12',
  portServer: '7601',
  bukaChromeOtomatis: '0',
  userAgent: ''
};

router.get('/settings', (req, res) => {
  const d = db.getDB();
  const hasil = { ...BAWAAN };
  try {
    const r = d.exec('SELECT key, value FROM settings');
    if (r[0]) r[0].values.forEach(([k, v]) => { hasil[k] = v; });
  } catch (_) {}
  res.json({ ok: true, settings: hasil, bawaan: BAWAAN });
});

router.get('/cadangan', (req, res) => {
  try {
    const cadangan = require('../inti/cadangan');
    const paket = cadangan.ekspor();
    const nama = 'ytmads-cadangan-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.json';
    res.json({ ok: true, nama, paket, ringkas: paket.ringkas });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/cadangan/impor', (req, res) => {
  try {
    const cadangan = require('../inti/cadangan');
    const badan = req.body || {};
    const paket = badan.paket || badan;
    const hasil = cadangan.impor(paket, { ganti: badan.ganti !== false, mode: badan.mode });
    res.json({ ok: true, ...hasil });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

router.post('/cadangan/pratinjau', (req, res) => {
  try {
    const cadangan = require('../inti/cadangan');
    const badan = req.body || {};
    res.json(cadangan.pratinjau(badan.paket || badan));
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

router.put('/settings', (req, res) => {
  const d = db.getDB();
  const isi = req.body || {};
  try {
    for (const [k, v] of Object.entries(isi)) {
      if (k === '__proto__' || k === 'constructor') continue;
      d.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [String(k), String(v)]);
    }
    db.saveDB();
    logbuf.sukses('settings', `Pengaturan disimpan (${Object.keys(isi).length} kunci)`);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ═══════════════════════════════════════════
//  PROFIL CHROME — 1 channel = 1 profil
// ═══════════════════════════════════════════
router.get('/profiles', (req, res) => {
  const r = profil.ringkasan();
  res.json({ ok: true, ...r });
});

router.get('/profiles/chrome', (req, res) => {
  res.json({
    ok: true,
    ditemukan: profil.cariChrome(),
    kandidat: profil.kandidatChrome().map(p => ({ path: p, ada: fs.existsSync(p) }))
  });
});

router.post('/profiles', (req, res) => {
  const meta = profil.buatProfil(req.body || {});
  // cerminkan ke DB supaya ikut terbawa di ekspor
  try {
    const d = db.getDB();
    d.run(`INSERT INTO chrome_profiles
      (slug, nama, label, catatan, start_url, user_agent, proxy, debug_port, channel_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [meta.slug, meta.nama, meta.label, meta.catatan, meta.startUrl, meta.userAgent,
        meta.proxy, meta.debugPort, meta.channelId || '']);
    db.saveDB();
  } catch (_) {}
  logbuf.sukses('profil', `Profil baru dibuat: ${meta.nama} (${meta.slug})`);
  res.json({ ok: true, profil: meta });
});

router.put('/profiles/:slug', (req, res) => {
  const meta = profil.ubahProfil(req.params.slug, req.body || {});
  logbuf.info('profil', `Profil diubah: ${meta.nama}`);
  res.json({ ok: true, profil: meta });
});

router.delete('/profiles/:slug', (req, res) => {
  profil.hapusProfil(req.params.slug);
  try {
    const d = db.getDB();
    d.run('DELETE FROM chrome_profiles WHERE slug = ?', [req.params.slug]);
    db.saveDB();
  } catch (_) {}
  logbuf.ingat('profil', `Profil dihapus: ${req.params.slug}`);
  res.json({ ok: true });
});

router.post('/profiles/:slug/open', (req, res) => {
  const r = profil.bukaChrome(req.params.slug);
  logbuf.sukses('profil', `Chrome dibuka untuk profil ${req.params.slug} (port CDP ${r.port})`);
  res.json({ ok: true, ...r });
});

router.post('/profiles/:slug/close', (req, res) => {
  const r = profil.tutupChrome(req.params.slug);
  logbuf.info('profil', `Chrome ditutup untuk profil ${req.params.slug}`);
  res.json({ ok: true, ...r });
});

router.get('/profiles/:slug/status', bungkus(async (req, res) => {
  const s = await profil.statusProfil(req.params.slug);
  res.json({ ok: true, ...s });
}));

// Deteksi channel yang login di profil (lewat CDP)
router.post('/profiles/:slug/detect', bungkus(async (req, res) => {
  const h = await profil.deteksiChannel(req.params.slug);
  res.json({ ok: true, hasil: h });
}));

// Sinkronkan metadata profil ↔ tabel channels (untuk live & analytic)
router.post('/profiles/:slug/sync-channel', bungkus(async (req, res) => {
  const meta = profil.bacaMeta(req.params.slug);
  if (!meta) throw new Error('Profil tidak ditemukan: ' + req.params.slug);
  const d = db.getDB();
  const id = meta.channelId || ('ch-' + meta.slug);
  const nama = meta.youtubeChannelName || meta.nama || meta.slug;

  const ada = d.exec('SELECT id FROM channels WHERE id = ?', [id]);
  if (ada[0] && ada[0].values.length) {
    d.run('UPDATE channels SET name = ?, youtube_channel_id = ?, youtube_channel_name = ? WHERE id = ?',
      [nama, meta.youtubeChannelId || '', nama, id]);
  } else {
    d.run(`INSERT INTO channels (id, name, rtmp_url, stream_key, youtube_channel_id, youtube_channel_name)
      VALUES (?, ?, '', '', ?, ?)`, [id, nama, meta.youtubeChannelId || '', nama]);
  }
  profil.ubahProfil(req.params.slug, { channelId: id, youtubeChannelName: nama });
  db.saveDB();
  logbuf.sukses('profil', `Profil ${meta.slug} disinkronkan ke channel ${id}`);
  res.json({ ok: true, channelId: id, nama });
}));

// ═══════════════════════════════════════════
//  LIVE — mode COPY (tanpa encode ulang)
// ═══════════════════════════════════════════
router.get('/live', (req, res) => {
  //  `siaran`  = semua (kompatibel ke belakang)
  //  `aktif`   = hanya yang masih berjalan → kartu "Siaran Aktif"
  //  `selesai` = yang sudah berakhir → tabel Riwayat
  //  Dulu hanya ada `siaran` (semua), jadi siaran yang sudah dihentikan
  //  tetap menggantung di "Siaran Aktif".
  res.json({
    ok: true,
    siaran: live.daftarLive(),
    aktif: live.daftarLive({ aktif: true }),
    selesai: live.daftarLive({ selesai: true }),
    statistik: live.statistik()
  });
});

router.get('/live/stats', (req, res) => {
  res.json({ ok: true, ...live.statistik() });
});

// Periksa kelayakan berkas SEBELUM live (copy atau perlu encode)
router.post('/live/check', bungkus(async (req, res) => {
  const { berkas, sumber } = req.body || {};
  let target = berkas;
  let infoAset = null;
  if (!target && sumber) {
    infoAset = await gdrive.siapkanSumber(sumber, { pakaiCache: true });
    target = infoAset.path;
  }
  if (!target) throw new Error('Isi "berkas" (path di PC) atau "sumber" (tautan Google Drive)');
  const info = await live.periksaSumber(target);
  res.json({
    ok: true, info,
    berkas: target, nama: path.basename(target),
    aset: infoAset ? { nama: infoAset.nama, ukuran: infoAset.ukuran, dariCache: !!infoAset.dariCache } : null,
    rekomendasi: info.bisaCopy ? 'copy' : 'encode'
  });
}));


// Daftar isi folder Google Drive (video + gambar)
router.post('/live/daftar-gdrive', bungkus(async (req, res) => {
  const tautanRaw = String((req.body && req.body.tautan) || '').trim();
  const jenis = String((req.body && req.body.jenis) || 'semua').toLowerCase();
  if (!tautanRaw) throw new Error('Tautan Google Drive belum diisi');
  const tautanList = tautanRaw.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const isGambar = (nama) => /\.(jpe?g|png|webp|gif|bmp|tiff?|heic)$/i.test(String(nama || ''));
  const isVideo = (nama) => /\.(mp4|mkv|webm|mov|avi|m4v|flv|wmv|mpeg|mpg)$/i.test(String(nama || ''));
  let semua = [];
  let errorTerakhir = null;
  for (const tautan of tautanList) {
    try {
      const daftar = await gdrive.daftarFolderGDrive(tautan, { hanyaGambar: false, maks: 300 });
      semua.push(...daftar);
    } catch (e) {
      errorTerakhir = e;
      console.warn('Gagal daftar GDrive:', tautan.slice(0, 60), e.message);
    }
  }
  if (!semua.length && errorTerakhir) {
    throw errorTerakhir;   // biar frontend dapat pesan jelas, bukan daftar kosong
  }
  let hasil = semua;
  if (jenis === 'video') {
    hasil = semua.filter(b => isVideo(b.nama));
  } else if (jenis === 'gambar') {
    hasil = semua.filter(b => isGambar(b.nama));
  }
  res.json({ ok: true, jumlah: hasil.length, berkas: hasil, sumber: tautanList.length });
}));

router.post('/live/start', bungkus(async (req, res) => {
  const b = req.body || {};
  if (!b.channelId) throw new Error('channelId wajib diisi');
  if (b.berkas) pastikanBerkasMilikChannel(b.channelId, b.berkas, 'Berkas video');
  if (b.thumbnail?.berkas) pastikanBerkasMilikChannel(b.channelId, b.thumbnail.berkas, 'Thumbnail');
  if (b.thumbnail?.folder) pastikanFolderMilikChannel(b.channelId, b.thumbnail.folder, 'Folder thumbnail');
  const s = await live.mulaiLive(b);
  res.json({ ok: true, siaran: s });
}));

// Buat siaran YouTube OTOMATIS (broadcast + kunci + ikat) — sekali login
//
// POIN 1 & 4: rute ini dulu HANYA meneruskan judul/deskripsi/privasi/
// autoMulai/autoStop/orientasi/fps — `kategoriId` dan `tags` yang sudah
// dikirim UI DIBUANG di sini, sehingga siaran selalu jatuh ke kategori
// bawaan YouTube (24 = Hiburan) dan daftar tag selalu kosong. Sekarang
// SELURUH isi permintaan diteruskan apa adanya (termasuk thumbnail).
router.post('/live/prepare', bungkus(async (req, res) => {
  const b = req.body || {};
  if (!b.channelId) throw new Error('channelId wajib diisi');
  const br = await live.siapkanSiaranOtomatis(b.channelId, {
    judul: b.judul,
    deskripsi: b.deskripsi,
    tags: b.tags,
    kategoriId: b.kategoriId,
    privasi: b.privasi,
    autoMulai: b.autoMulai,
    autoStop: b.autoStop,
    orientasi: b.orientasi,
    fps: b.fps,
    thumbnail: b.thumbnail,
    madeWithAI: !!b.madeWithAI
  });
  res.json({ ok: true, siaran: br });
}));

router.post('/live/stop/:id', (req, res) => {
  res.json({ ok: true, siaran: live.hentikanLive(req.params.id, req.body || {}) });
});

router.post('/live/stop-all', (req, res) => {
  const hasil = live.hentikanSemua();
  res.json({ ok: true, dihentikan: hasil.length, siaran: hasil });
});

router.get('/live/:id/log', (req, res) => {
  // riwayat() MELEMPAR kalau id-nya tidak ada. Dulu rute ini tidak
  // menangkapnya sehingga menjawab HTTP 500. Akibatnya, begitu siaran
  // dihentikan / aplikasi dijalankan ulang, polling log dari UI yang
  // masih berjalan akan terus menerima 500 dan menampilkan galat
  // berulang. Sekarang dijawab 404 dengan pesan yang jelas.
  let r;
  try {
    r = live.riwayat(req.params.id);
  } catch (e) {
    return res.status(404).json({ ok: false, error: 'Siaran tidak ditemukan (mungkin sudah berakhir)', riwayat: [] });
  }
  res.json({ ok: true, ...r });
});

// POIN 5 — unduh berkas subtitle (.srt) hasil auto subtitle siaran ini.
//  Kalau berkas belum pernah disimpan (mis. siaran masih jalan), SRT
//  disusun saat itu juga dari judul & deskripsi siaran — jadi tombol
//  unduh selalu memberi hasil, bukan error kosong.
router.get('/live/:id/subtitle', (req, res) => {
  const s = live.siaran.get(req.params.id);
  if (!s) return res.status(404).json({ ok: false, error: 'Siaran tidak ditemukan' });

  let isi = '';
  let nama = 'subtitle.srt';
  if (s.subtitleBerkas) {
    try {
      isi = require('fs').readFileSync(s.subtitleBerkas, 'utf8');
      nama = require('path').basename(s.subtitleBerkas);
    } catch (_) { isi = ''; }
  }
  if (!isi) {
    try {
      const sub = require('../inti/subtitle');
      isi = sub.susunSRT(s.judulDipakai || s.judul, s.deskripsiDipakai || '', {});
      nama = String(s.judulDipakai || s.judul || 'subtitle').replace(/[^\w\-]+/g, '-').slice(0, 60) + '.srt';
    } catch (_) { isi = ''; }
  }
  if (!isi) return res.status(404).json({ ok: false, error: 'Judul & deskripsi kosong — tidak ada subtitle untuk siaran ini' });

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${nama}"`);
  res.send(isi);
});

// POIN 5 — pratinjau SRT tanpa mengunduh (untuk memeriksa isinya cepat).
router.get('/live/:id/subtitle/preview', (req, res) => {
  const s = live.siaran.get(req.params.id);
  if (!s) return res.status(404).json({ ok: false, error: 'Siaran tidak ditemukan' });
  const sub = require('../inti/subtitle');
  const isi = sub.susunSRT(s.judulDipakai || s.judul, s.deskripsiDipakai || '', {});
  const cek = sub.periksaSRT(isi);
  res.json({ ok: true, srt: isi, cek, berkas: s.subtitleBerkas || '', trackId: s.subtitleTrackId || '' });
});

// ═══════════════════════════════════════════
//  ANALYTIC BANYAK CHANNEL
// ═══════════════════════════════════════════
router.get('/analytic', (req, res) => {
  res.json({ ok: true, ...analytic.dariCache(), channel: analytic.semuaChannel().map(c => ({ id: c.id, nama: c.name })) });
});

router.post('/analytic/pull', bungkus(async (req, res) => {
  const { hari } = req.body || {};
  const r = await analytic.tarikSemua({ hari: hari || 28 });
  res.json({ ok: true, ...r });
}));

router.post('/analytic/pull/:channelId', bungkus(async (req, res) => {
  const r = await analytic.tarikChannel(req.params.channelId, { hari: (req.body || {}).hari || 28 });
  res.json({ ok: true, ...r });
}));

// ═══════════════════════════════════════════
//  LOG APLIKASI (sejak app dibuka)
// ═══════════════════════════════════════════
router.get('/logs', (req, res) => {
  const { level, cari, batas, sejak } = req.query;
  res.json({ ok: true, ...logbuf.daftar({ level, cari, batas, sejak }), statistik: logbuf.statistik() });
});

router.get('/logs/stats', (req, res) => {
  res.json({ ok: true, ...logbuf.statistik() });
});

router.delete('/logs', (req, res) => {
  logbuf.bersihkan();
  res.json({ ok: true });
});

router.get('/logs/file', (req, res) => {
  const f = logbuf.berkasLog();
  if (!f || !fs.existsSync(f)) return res.status(404).json({ ok: false, error: 'Berkas log belum ada' });
  res.download(f, path.basename(f));
});

// ═══════════════════════════════════════════
//  LISENSI (online + kunci device)
// ═══════════════════════════════════════════
router.get('/license', (req, res) => {
  res.json({ ok: true, ...lisensi.statusLengkap(db.getDB()) });
});

router.post('/license/activate', bungkus(async (req, res) => {
  const { key, email } = req.body || {};
  if (!key) return res.status(400).json({ ok: false, error: 'Kunci lisensi wajib diisi' });
  const r = await lisensi.activateLicense(db.getDB(), key, { email });
  if (r.success) {
    logbuf.sukses('lisensi', `Lisensi diaktifkan${r.online ? ' (terverifikasi server)' : ' (mode offline)'}`);
  } else {
    logbuf.ingat('lisensi', `Aktivasi ditolak: ${r.error}`);
  }
  res.json({ ok: !!r.success, ...r });
}));

router.post('/license/verify', bungkus(async (req, res) => {
  const r = await lisensi.verifikasiKeServer(db.getDB());
  if (r.valid) logbuf.sukses('lisensi', 'Verifikasi online berhasil');
  else logbuf.ingat('lisensi', `Verifikasi online: ${r.error || r.status}`);
  res.json({ ok: !!r.valid, ...r });
}));

// ═══════════════════════════════════════════
//  TOKEN OAUTH — "login sekali, token unlimited"
// ═══════════════════════════════════════════
const token = require('../inti/token');

router.get('/tokens', (req, res) => {
  res.json({
    ok: true,
    batasTestingHari: token.UMUR_TOKEN_TESTING_HARI,
    ringkas: {
      total: token.semuaToken().length,
      awet: token.semuaToken().filter(t => t.refresh_token).length
    },
    channel: token.kesehatanSemua()
  });
});

router.get('/tokens/:channelId', (req, res) => {
  res.json({ ok: true, ...token.kesehatan(req.params.channelId) });
});

// Segarkan sekarang (paksa ambil access token baru)
router.post('/tokens/:channelId/refresh', bungkus(async (req, res) => {
  const r = await token.tokenAkses(req.params.channelId, { paksa: true });
  res.json({ ok: true, ...r });
}));

// Segarkan semua channel sekaligus
router.post('/tokens/refresh-all', bungkus(async (req, res) => {
  const hasil = await token.segarkanSemua();
  res.json({ ok: true, hasil, gagal: hasil.filter(h => !h.ok).length });
}));

// ═══════════════════════════════════════════
//  PENJELAJAH BERKAS (untuk pilih video di PC)
// ═══════════════════════════════════════════
router.get('/files/browse', (req, res) => {
  const dir = req.query.dir || '';
  try {
    res.json({ ok: true, ...telusuri(dir) });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

router.post('/files/check', (req, res) => {
  res.json({ ok: true, ...periksaBerkas((req.body || {}).berkas) });
});

// ═══════════════════════════════════════════
//  KREDENSIAL OAUTH MULTI (menu Setting)
//  Client ID / Client Secret bisa lebih dari satu; channel memakainya
//  bergantian sehingga kuota 10.000 unit/hari bisa dipecah antar proyek.
// ═══════════════════════════════════════════
const kredensial = require('../inti/kredensial');

// Client Secret TIDAK boleh keluar dari server. `kredensial.cari()` memang
// mengembalikan secret (dipakai internal oleh token.js untuk tukar token),
// jadi setiap balasan HTTP WAJIB disaring dulu lewat sini.
function tanpaRahasia(k) {
  if (!k || typeof k !== 'object') return k;
  const { clientSecret, ...sisa } = k;
  return { ...sisa, adaSecret: !!clientSecret };
}

// Daftar kredensial + kuota realtime sisa/total
router.get('/kredensial', (req, res) => {
  // ── AKAR BUG "kartu kredensial tidak pernah muncul" ──────────────────
  //  Rute ini dulu mengirim daftar dengan nama `daftar`, sedangkan UI
  //  membaca `k.kredensial` → hasilnya SELALU dianggap kosong sehingga
  //  kartu kredensial (beserta tombol Ubah / Nonaktifkan / HAPUS) tidak
  //  pernah dirender. Sekarang dikirim dengan KEDUA nama supaya klien
  //  lama maupun baru sama-sama bekerja.
  const daftar = kredensial.daftar();
  let statusLogin = {};
  try {
    const tokenMod = require('../inti/token');
    statusLogin = tokenMod.statusSemuaKredensial(daftar.map(x => x.id));
  } catch (_) {}
  const enriched = daftar.map(x => ({
    ...x,
    sudahLogin: !!statusLogin[String(x.id)],
    statusLogin: statusLogin[String(x.id)] ? 'login' : 'belum-login'
  }));
  res.json({ ok: true, daftar: enriched, kredensial: enriched, kuota: kredensial.kuota() });
});

// Hanya data kuota (untuk auto-refresh cepat di UI)
router.get('/kredensial/kuota', (req, res) => {
  res.json({ ok: true, ...kredensial.kuota() });
});

router.post('/kredensial', (req, res) => {
  try {
    const b = req.body || {};
    const baru = kredensial.tambah({
      label: b.label, clientId: b.clientId, clientSecret: b.clientSecret,
      catatan: b.catatan, aktif: b.aktif,
      channelId: b.channelId || (Array.isArray(b.channelIds) ? b.channelIds[0] : b.channelIds)
    });
    res.json({ ok: true, kredensial: tanpaRahasia(baru), kuota: kredensial.kuota() });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

router.put('/kredensial/:id', (req, res) => {
  try {
    const b = req.body || {};
    const hasil = kredensial.ubah(req.params.id, {
      label: b.label, clientId: b.clientId, clientSecret: b.clientSecret,
      catatan: b.catatan, aktif: b.aktif,
      channelId: b.channelId !== undefined ? b.channelId : (Array.isArray(b.channelIds) ? b.channelIds[0] : b.channelIds)
    });
    res.json({ ok: true, kredensial: tanpaRahasia(hasil), kuota: kredensial.kuota() });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

router.delete('/kredensial/:id', (req, res) => {
  try {
    kredensial.hapus(req.params.id);
    res.json({ ok: true, kuota: kredensial.kuota() });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

// Tunjuk credential untuk SATU channel. Credential yang sama tidak boleh
// dipakai channel lain; satu channel masih boleh memiliki beberapa credential unik.
router.post('/kredensial/tunjuk', (req, res) => {
  try {
    const { channelId, channelIds, credentialId } = req.body || {};
    const target = channelId || (Array.isArray(channelIds) ? channelIds[0] : channelIds);
    if (!credentialId || !target) throw new Error('channelId dan credentialId wajib diisi');
    if (Array.isArray(channelIds) && channelIds.length > 1) {
      throw new Error('Satu credential hanya boleh ditempel ke satu channel.');
    }
    const terikat = kredensial.ikatKeChannel(credentialId, target, { gantiSemua: false });
    return res.json({ ok: true, channel: terikat });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

// ═══════════════════════════════════════════
//  USER AGENT PER PROFIL (permanen)
//  User Agent dipilih/diset SEKALI per profil channel lalu dikunci.
// ═══════════════════════════════════════════
const profilUA = require('../inti/profil');
const useragent = require('../inti/useragent');

// Daftar pilihan UA siap pakai + UA bawaan OS ini
router.get('/useragent/daftar', (req, res) => {
  res.json({
    ok: true,
    daftar: useragent.daftar(),
    bawaan: useragent.uaBawaanOS(),
    sistem: process.platform
  });
});

// UA satu profil
router.get('/profiles/:slug/useragent', (req, res) => {
  try {
    res.json({ ok: true, ...profilUA.infoUA(req.params.slug) });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

// Ganti UA sebuah profil secara SENGAJA (satu-satunya jalur yang diizinkan)
router.post('/profiles/:slug/useragent', (req, res) => {
  try {
    const { userAgent, kode } = req.body || {};
    const nilai = kode || userAgent;
    if (!nilai) throw new Error('userAgent atau kode wajib diisi');
    profilUA.gantiUA(req.params.slug, nilai);
    res.json({ ok: true, ...profilUA.infoUA(req.params.slug) });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

// Terapkan UA permanen ke SEMUA profil yang belum punya (idempoten)
router.post('/useragent/pastikan-semua', (req, res) => {
  const hasil = { diperiksa: 0, diisi: 0, sudah: 0, profil: [] };
  try {
    for (const p of profilUA.daftarProfil()) {
      hasil.diperiksa++;
      const sebelum = p.userAgent || '';
      const sesudah = profilUA.pastikanUA(p.slug);
      if (!sebelum && sesudah && sesudah.userAgent) {
        hasil.diisi++;
        hasil.profil.push({ slug: p.slug, userAgent: sesudah.userAgent });
      } else hasil.sudah++;
    }
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
  res.json({ ok: true, ...hasil });
});

// ═══════════════════════════════════════════
//  JADWAL REFRESH ANALYTIC (harian 00:00 WIB)
// ═══════════════════════════════════════════
// `analytic` sudah di-require di bagian atas berkas ini.

router.get('/analytic/jadwal', (req, res) => {
  res.json({ ok: true, ...analytic.jadwalInfo() });
});

router.post('/analytic/jadwal', (req, res) => {
  try {
    const { jamWib, aktif } = req.body || {};
    res.json({ ok: true, ...analytic.aturJadwal({ jamWib, aktif }) });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

// Jalankan refresh sekarang (manual, tombol "Refresh Sekarang")
router.post('/analytic/refresh', bungkus(async (req, res) => {
  const hasil = await analytic.refreshSemua({ paksa: true });
  res.json({ ok: true, ...hasil });
}));

// Ringkasan per-channel: VIEW 48H, JAM TAYANG, SUBSCRIBE
router.get('/analytic/per-channel', (req, res) => {
  res.json({ ok: true, ...analytic.perChannel() });
});

// ═══════════════════════════════════════════
//  SPINTAX (judul / deskripsi / tags)
//  Dipakai form "Add Item" dan form Live Streaming untuk pratinjau.
// ═══════════════════════════════════════════
const spintax = require('../inti/spintax');

// Periksa SATU kolom (dipakai pratinjau langsung di form judul/deskripsi/tags)
router.post('/spintax', (req, res) => {
  const teks = String((req.body || {}).teks || '');
  const i = spintax.info(teks);
  res.json({ ok: true, ada: i.ada, valid: i.valid, pesan: i.pesan, kombinasi: i.kombinasi, blok: i.blok, contoh: i.contoh });
});

// Pratinjau: berapa kombinasi + contoh hasil
router.post('/spintax/pratinjau', (req, res) => {
  const b = req.body || {};
  const judul = String(b.judul || '');
  const deskripsi = String(b.deskripsi || '');
  const tags = Array.isArray(b.tags) ? b.tags.join(', ') : String(b.tags || '');
  res.json({
    ok: true,
    judul: spintax.info(judul),
    deskripsi: spintax.info(deskripsi),
    tags: spintax.info(tags),
    ada: spintax.adaSpintax(judul + ' ' + deskripsi + ' ' + tags)
  });
});

// Susun sekali (tombol "Acak Lagi")
router.post('/spintax/susun', (req, res) => {
  const b = req.body || {};
  res.json({
    ok: true,
    judul: spintax.susun(b.judul || ''),
    deskripsi: spintax.susun(b.deskripsi || ''),
    tags: (Array.isArray(b.tags) ? b.tags : String(b.tags || '').split(','))
      .map(t => spintax.susun(String(t)).trim()).filter(Boolean)
  });
});

// ═══════════════════════════════════════════
//  KATEGORI SIARAN (item 4 + poin 1)
// ═══════════════════════════════════════════
//  Daftar diambil dari YouTube (videoCategories.list) memakai token channel
//  yang sudah login, supaya id yang dipilih PASTI sah untuk negara user.
//  Kalau gagal (offline/kuota/token), otomatis jatuh ke daftar statis
//  bawaan supaya dropdown tidak pernah kosong.
router.get('/kategori', bungkus(async (req, res) => {
  const region = String(req.query.region || 'ID').toUpperCase().slice(0, 2);
  const cadangan = { kategori: kategoriMod.KATEGORI, bawaan: kategoriMod.BAWAAN, sumber: 'statis', region };

  // Sudah ada simpanan segar? pakai itu tanpa memanggil jaringan.
  const simpanan = kategoriMod.dariSimpanan();
  if (simpanan && simpanan.region === region) {
    return res.json({ ok: true, kategori: simpanan.daftar, bawaan: kategoriMod.BAWAAN, sumber: 'youtube', region, dariSimpanan: true });
  }

  // Ambil token dari channel mana pun yang sudah login
  let accessToken = '';
  try {
    const channel = token.channelPertama ? token.channelPertama() : null;
    if (channel && channel.id) {
      const t = await token.tokenAkses(channel.id);
      accessToken = t && t.accessToken ? t.accessToken : '';
    }
  } catch (_) { accessToken = ''; }

  if (!accessToken) return res.json({ ok: true, ...cadangan, alasan: 'belum ada channel yang login' });

  try {
    const daftar = await kategoriMod.muatDariYouTube(accessToken, region);
    res.json({ ok: true, kategori: daftar, bawaan: kategoriMod.BAWAAN, sumber: 'youtube', region });
  } catch (e) {
    res.json({ ok: true, ...cadangan, alasan: e.message });
  }
}));

// Paksa muat ulang daftar kategori dari YouTube (tombol "Muat Ulang")
router.post('/kategori/muat-ulang', bungkus(async (req, res) => {
  const region = String((req.body && req.body.region) || 'ID').toUpperCase().slice(0, 2);
  kategoriMod.lupakanSimpanan();
  let accessToken = '';
  try {
    const channel = token.channelPertama ? token.channelPertama() : null;
    if (channel && channel.id) {
      const t = await token.tokenAkses(channel.id);
      accessToken = t && t.accessToken ? t.accessToken : '';
    }
  } catch (_) {}
  if (!accessToken) return res.json({ ok: true, kategori: kategoriMod.KATEGORI, bawaan: kategoriMod.BAWAAN, sumber: 'statis', region, alasan: 'belum ada channel yang login' });
  try {
    const daftar = await kategoriMod.muatDariYouTube(accessToken, region);
    res.json({ ok: true, kategori: daftar, bawaan: kategoriMod.BAWAAN, sumber: 'youtube', region });
  } catch (e) {
    res.json({ ok: true, kategori: kategoriMod.KATEGORI, bawaan: kategoriMod.BAWAAN, sumber: 'statis', region, alasan: e.message });
  }
}));

// ═══════════════════════════════════════════
//  THUMBNAIL / SAMPUL (poin 2)
// ═══════════════════════════════════════════
const thumbMod = require('../inti/thumb');

// Daftar berkas gambar di folder PC — dipakai UI untuk menampilkan pilihan
router.post('/thumbnail/daftar-folder', bungkus(async (req, res) => {
  const folder = String((req.body && req.body.folder) || '').trim();
  if (!folder) throw new Error('Folder belum diisi');
  const daftar = thumbMod.gambarDiFolder(folder);
  res.json({
    ok: true,
    folder,
    jumlah: daftar.length,
    gambar: daftar.slice(0, 300).map(p => {
      let ukuran = 0;
      try { ukuran = fs.statSync(p).size; } catch (_) {}
      return { nama: path.basename(p), path: p, ukuran };
    })
  });
}));

// Daftar berkas gambar di folder Google Drive
router.post('/thumbnail/daftar-gdrive', bungkus(async (req, res) => {
  const tautan = String((req.body && req.body.tautan) || '').trim();
  if (!tautan) throw new Error('Tautan folder Google Drive belum diisi');
  const daftar = await gdrive.daftarFolderGDrive(tautan, { hanyaGambar: true, maks: 500 });
  res.json({ ok: true, jumlah: daftar.length, gambar: daftar });
}));

// Uji pilih gambar TANPA memasang ke YouTube — untuk pratinjau di UI
router.post('/thumbnail/uji', bungkus(async (req, res) => {
  const b = req.body || {};
  const hasil = await thumbMod.pilihThumbnail({
    mode: b.mode,
    berkas: b.berkas,
    folder: b.folder,
    tautan: b.tautan
  });
  const previewUrl = simpanPreviewThumbnail(hasil.path);
  res.json({
    ok: true,
    terpilih: {
      nama: hasil.nama, path: hasil.path, ukuran: hasil.ukuran, asal: hasil.asal,
      dariCache: hasil.dariCache, daftar: hasil.daftar, previewUrl
    }
  });
}));

// Pratinjau gambar yang baru dipilih. Token bersifat sementara sehingga
// browser tidak perlu diberi akses langsung ke path file server.
router.get('/thumbnail/preview/:token', (req, res) => {
  const jalur = ambilPreviewThumbnail(req.params.token);
  if (!jalur || !fs.existsSync(jalur)) return res.status(404).end();
  try {
    const st = fs.statSync(jalur);
    if (!st.isFile() || st.size > 60 * 1024 * 1024 || !gdrive.namaGambar(jalur)) return res.status(404).end();
    res.sendFile(path.resolve(jalur), {
      headers: { 'Cache-Control': 'private, max-age=300' }
    });
  } catch (_) {
    res.status(404).end();
  }
});

// Status thumbnail untuk satu siaran (kalau sudah pernah dipasang)
router.get('/thumbnail/info', (req, res) => {
  const info = thumbMod.folderThumb();
  let jumlah = 0;
  try { jumlah = fs.readdirSync(info).filter(n => gdrive.namaGambar(n)).length; } catch (_) {}
  res.json({
    ok: true,
    folderCache: info,
    jumlahCache: jumlah,
    maksMB: Math.round(thumbMod.MAKS_BYTE / 1048576),
    mode: [
      { id: 'single', nama: 'Satu berkas di PC' },
      { id: 'folder', nama: 'Acak dari folder di PC' },
      { id: 'gdrive-file', nama: 'Satu berkas dari Google Drive' },
      { id: 'gdrive-folder', nama: 'Acak dari folder Google Drive' }
    ]
  });
});

// ═══════════════════════════════════════════
//  JADWAL START/STOP OTOMATIS (item 5)
// ═══════════════════════════════════════════
router.get('/jadwal', (req, res) => {
  res.json({
    ok: true,
    jadwal: jadwalMod.daftar(),
    ringkas: jadwalMod.ringkas(),
    scheduler: jadwalMod.statusPenjadwal(),
    sekarangWIB: jadwalMod.stempelWIB()
  });
});

// START = aktifkan mesin jadwal. Slot yang sudah lewat TIDAK di-catch-up;
// scheduler hanya menunggu slot berikutnya yang masih di masa depan.
router.post('/jadwal/start', (req, res) => {
  try {
    const scheduler = jadwalMod.mulaiJadwal(Array.isArray((req.body || {}).channelIds) ? (req.body || {}).channelIds : undefined);
    res.json({ ok: true, scheduler, jadwal: jadwalMod.daftar(), sekarangWIB: jadwalMod.stempelWIB() });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post('/jadwal/stop', (req, res) => {
  try {
    jadwalMod.hentikanPenjadwal();
    res.json({ ok: true, scheduler: jadwalMod.statusPenjadwal(), jadwal: jadwalMod.daftar(), sekarangWIB: jadwalMod.stempelWIB() });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post('/jadwal', (req, res) => {
  try {
    const j = jadwalMod.tambah(req.body || {});
    res.json({ ok: true, jadwal: j, ringkas: jadwalMod.ringkas() });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.put('/jadwal/:id', (req, res) => {
  try {
    const j = jadwalMod.ubah(req.params.id, req.body || {});
    res.json({ ok: true, jadwal: j, ringkas: jadwalMod.ringkas() });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/jadwal/:id/aktif', (req, res) => {
  try {
    const j = jadwalMod.setAktif(req.params.id, !!(req.body || {}).aktif);
    if (!j) return res.status(404).json({ ok: false, error: 'Jadwal tidak ditemukan' });
    res.json({ ok: true, jadwal: j, ringkas: jadwalMod.ringkas() });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.delete('/jadwal/:id', (req, res) => {
  try {
    jadwalMod.hapus(req.params.id);
    res.json({ ok: true, ringkas: jadwalMod.ringkas() });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// ═══════════════════════════════════════════
//  LIVE SETTINGS PER CHANNEL
//  Satu channel = satu ruang konfigurasi. Channel baru tanpa baris
//  settings selalu dikembalikan sebagai {} (bukan mengambil channel lain).
// ═══════════════════════════════════════════
function bacaLiveSettings(channelId) {
  const cid = String(channelId || '').trim();
  if (!cid) throw new Error('channelId wajib diisi');
  const rs = db.getDB().exec('SELECT settings_json FROM live_channel_settings WHERE channel_id = ? LIMIT 1', [cid]);
  if (!rs.length || !rs[0].values.length) return {};
  try { return JSON.parse(String(rs[0].values[0][0] || '{}')) || {}; } catch (_) { return {}; }
}

router.get('/live-settings', (req, res) => {
  try {
    const cid = String(req.query.channelId || '').trim();
    if (!cid) throw new Error('channelId wajib diisi');
    const rs = db.getDB().exec('SELECT id, name FROM channels WHERE id = ? LIMIT 1', [cid]);
    if (!rs.length || !rs[0].values.length) throw new Error('Channel tidak ditemukan');
    res.json({ ok: true, channelId: cid, settings: bacaLiveSettings(cid) });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.put('/live-settings', (req, res) => {
  try {
    const cid = String(req.body?.channelId || '').trim();
    if (!cid) throw new Error('channelId wajib diisi');
    const rs = db.getDB().exec('SELECT id FROM channels WHERE id = ? LIMIT 1', [cid]);
    if (!rs.length || !rs[0].values.length) throw new Error('Channel tidak ditemukan');
    const incoming = (req.body && req.body.settings && typeof req.body.settings === 'object') ? req.body.settings : {};
    // Simpan hanya field form Live Streaming. Jangan pernah menerima channelId
    // di dalam JSON settings sebagai sumber identitas.
    const allowed = [
      'judul','deskripsi','tags','orientasi','verticalStyle','privasi','kategoriId',
      'durasiMin','durasiMax','loop','otomatis','autoSubtitle','perpanjangPenonton','subtitleJudul',
      'subtitleDeskripsi','sumberMode','berkas','sumber','thumbnail','madeWithAI',
      // Auto-extend / acak settings
      'minVisitor','extendMenit','maxExtend',
      'acakMinVisitor','acakExtendMenit','acakMaxExtend',
      'acakMinEvent','acakMaxEvent','acakMenit','acakGeser','acakJumlahPerJam','acakStreamKeys','jamList',
      'liveAbadi','abadiVideo','abadiThumb','abadiJudul','abadiDeskripsi'
    ];
    const clean = {};
    for (const k of allowed) if (Object.prototype.hasOwnProperty.call(incoming, k)) clean[k] = incoming[k];
    db.getDB().run(`INSERT INTO live_channel_settings (channel_id, settings_json, updated_at) VALUES (?, ?, datetime('now'))\n      ON CONFLICT(channel_id) DO UPDATE SET settings_json=excluded.settings_json, updated_at=excluded.updated_at`, [cid, JSON.stringify(clean)]);
    db.saveDB();
    try { jadwalMod.sinkronLiveAbadi(); } catch (_) {}
    res.json({ ok: true, channelId: cid, settings: clean });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// ═══════════════════════════════════════════
//  AUTO LIVE HARIAN (poin 3)
//
//  Permintaan user: "tambahkan fitur daily auto live di fitur Mulai Siaran".
//  Bentuknya = jadwal yang ULANG TIAP HARI pada jam yang sama, dibuat
//  langsung dari formulir Mulai Siaran (tanpa kartu Jadwal terpisah).
//  Mesinnya tetap modul jadwal (main/jadwal.js) yang sudah punya penjadwal
//  20 detik + pengaman anti-siaran-ganda.
//
//  Satu channel = satu auto live harian (upsert), supaya klik berulang
//  tidak menumpuk jadwal yang saling bertabrakan.
// ═══════════════════════════════════════════
function daftarAutoHarian() {
  return jadwalMod.daftar().filter(j => j.ulangHarian);
}

function pastikanBerkasMilikChannel(channelId, berkas, label = 'Berkas') {
  if (!berkas) return;
  const chId = String(channelId || '').trim();
  const p = require('path');
  const fsLocal = require('fs');
  let nama = '';
  try {
    const rs = db.getDB().exec('SELECT name FROM channels WHERE id = ? LIMIT 1', [chId]);
    if (rs.length && rs[0].values.length) nama = String(rs[0].values[0][0] || '');
  } catch (_) {}
  if (!nama) throw new Error('Channel tidak ditemukan.');
  const root = p.resolve(require('../inti/aset').folderKanalId(chId, nama, true));

  // Jika hanya nama file (tanpa path), cek di dalam folder aset channel
  let target = String(berkas);
  if (!target.includes('/') && !target.includes('\\')) {
    const candidate = p.join(root, target);
    if (fsLocal.existsSync(candidate)) {
      return; // OK, file ada di folder channel
    }
    // coba case-insensitive
    try {
      const files = fsLocal.readdirSync(root);
      const found = files.find(f => f.toLowerCase() === target.toLowerCase());
      if (found && fsLocal.existsSync(p.join(root, found))) return;
    } catch (_) {}
    throw new Error(`${label} tidak ditemukan di folder aset channel.`);
  }

  target = p.resolve(target);
  if (!target.startsWith(root + p.sep) && target !== root) {
    throw new Error(`${label} harus berada di folder aset channel yang sedang dipilih.`);
  }
  if (!fsLocal.existsSync(target)) throw new Error(`${label} tidak ditemukan.`);
}

function pastikanFolderMilikChannel(channelId, folder, label = 'Folder') {
  if (!folder) return;
  const p = require('path');
  let nama = '';
  try {
    const rs = db.getDB().exec('SELECT name FROM channels WHERE id = ? LIMIT 1', [String(channelId || '')]);
    if (rs.length && rs[0].values.length) nama = String(rs[0].values[0][0] || '');
  } catch (_) {}
  if (!nama) throw new Error('Channel tidak ditemukan.');
  const root = p.resolve(require('../inti/aset').folderKanalId(String(channelId || ''), nama, true));
  const target = p.resolve(String(folder));
  if (!(target === root || target.startsWith(root + p.sep))) throw new Error(`${label} harus berada di folder aset channel yang sedang dipilih.`);
}

/** Waktu mulai berikutnya (hari ini, atau besok bila jamnya sudah lewat). */
function waktuMulaiHarian(jam) {
  const hhmm = String(jam || '').trim().slice(0, 5);
  if (!/^\d{2}:\d{2}$/.test(hhmm)) throw new Error('Jam mulai tidak sah (pakai format HH:MM)');
  let mulai = jadwalMod.stempelWIB().slice(0, 10) + 'T' + hhmm;
  const d = jadwalMod.dariWIB(mulai);
  if (!d) throw new Error('Waktu mulai tidak sah');
  if (d.getTime() <= Date.now() + 60000) mulai = jadwalMod.tambahHari(mulai, 1);
  return mulai;
}

// Pratinjau thumbnail yang AKAN dipakai tiap jadwal channel (lokal saja, 0 unit YouTube).
router.get('/auto-live/thumb-rencana', (req, res) => {
  const cid = String(req.query.channelId || '').trim();
  const hasil = {};
  if (cid) {
    for (const j of daftarAutoHarian().filter(x => String(x.channelId || '') === cid).slice(0, 80)) {
      try {
        const r = jadwalMod.rencanaThumb(j);
        hasil[j.id] = { nama: r.nama, label: r.label, status: r.status, previewUrl: r.jalur ? simpanPreviewThumbnail(r.jalur) : '' };
      } catch (e) { hasil[j.id] = { nama: '', label: 'gagal: ' + e.message, status: 'galat', previewUrl: '' }; }
    }
  }
  res.json({ ok: true, rencana: hasil });
});

router.get('/auto-live', async (req, res) => {
  // IMPORTANT: auto-live is strictly channel-scoped.  If the UI asks for a
  // channel, NEVER send schedules from other channels to the browser.  This
  // prevents stale/global state from leaking into another channel's form.
  const semua = daftarAutoHarian();
  const requested = String(req.query.channelId || '').trim();
  const requestedId = String(req.query.id || '').trim();
  const owner = requestedId ? semua.find(j => String(j.id) === requestedId) : null;
  const channelId = requested || (owner ? String(owner.channelId || '') : '');
  let daftar = channelId
    ? semua.filter(j => String(j.channelId || '') === channelId)
    : [];

  // Isi nama file acak dari GDrive supaya tampil di kartu (hanya yang belum punya)
  const butuhNama = daftar.filter(j => (!j.videoNama && j.sumber && /\/folders\//i.test(j.sumber)) ||
                                       (!j.gambarNama && j.thumbnail && j.thumbnail.tautan && /\/folders\//i.test(j.thumbnail.tautan)));
  if (butuhNama.length) {
    await Promise.all(butuhNama.map(j => jadwalMod.isiNamaFileAcak(j.id).catch(() => {})));
    // Baca ulang setelah diisi
    daftar = daftarAutoHarian().filter(j => String(j.channelId || '') === channelId);
  }

  res.json({
    ok: true,
    daftar,
    channelId,
    ringkas: jadwalMod.ringkas(),
    scheduler: jadwalMod.statusPenjadwal(),
    sekarangWIB: jadwalMod.stempelWIB()
  });
});

function hapusSemuaHandler(req, res) {
  try {
    const cid = String(req.query.channelId || req.body?.channelId || '').trim();
    if (!cid) throw new Error('channelId wajib diisi');
    // Hapus SEMUA jadwal yang channelId-nya cocok (harian / bukan, aktif / mati)
    const semua = jadwalMod.daftar();
    let jumlah = 0;
    for (const j of semua) {
      if (String(j.channelId || '') === cid || String(j.channel_id || '') === cid) {
        try { jadwalMod.hapus(j.id); jumlah++; } catch (_) {}
      }
    }
    logbuf.info('jadwal', `Hapus semua jadwal channel ${cid}: ${jumlah} item`);
    res.json({ ok: true, jumlah, channelId: cid });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
}
router.delete('/auto-live/hapus-semua', hapusSemuaHandler);
router.post('/auto-live/hapus-semua', hapusSemuaHandler);


router.get('/gdrive/daftar', bungkus(async (req, res) => {
  const tautanRaw = String(req.query.tautan || '').trim();
  if (!tautanRaw) throw new Error('tautan wajib');
  const tautanList = tautanRaw.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const gdrive = require('../inti/gdrive');
  let semua = [];
  for (const tautan of tautanList) {
    try {
      const daftar = await gdrive.daftarFolderGDrive(tautan, { hanyaGambar: false, maks: 200 });
      semua.push(...daftar);
    } catch (e) {
      console.warn('Gagal daftar GDrive:', e.message);
    }
  }
  res.json({ ok: true, daftar: semua, sumber: tautanList.length });
}));

// MULTI-DURASI-FIX: event duration strictly respects user min/max inputs.
router.post('/auto-live/multi', bungkus(async (req, res) => {
  const b = req.body || {};
  if (!b.channelId) throw new Error('Pilih channel dulu');
  const videos = Array.isArray(b.videos) ? b.videos : [];
  if (!videos.length) throw new Error('Daftar video kosong');
  const streamKeysMasuk = Array.isArray(b.streamKeys) ? b.streamKeys.map(k => String(k || '').trim()).filter(Boolean) : [];
  if (!streamKeysMasuk.length) throw new Error('Tempel minimal satu stream key di kotak Stream Key');
  // Acak stream key yang diberikan pengguna di server juga, lalu dibagikan bergiliran.
  for (let i = streamKeysMasuk.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [streamKeysMasuk[i], streamKeysMasuk[j]] = [streamKeysMasuk[j], streamKeysMasuk[i]];
  }
  b.streamKeys = streamKeysMasuk;
  const master = Math.max(1, Math.min(20, Number(b.master) || 5));
  const jumlahEvent = Math.max(1, Math.min(100, Number(b.jumlahEvent) || 25));
  const geser = Math.max(1, Math.min(15, Number(b.geser) || 5));
  const minDurMasuk = Number(b.durasiMinMenit);
  const maxDurMasuk = Number(b.durasiMaxMenit);
  if (!Number.isFinite(minDurMasuk) || !Number.isFinite(maxDurMasuk) || minDurMasuk < 1 || maxDurMasuk < minDurMasuk || maxDurMasuk > 1440) {
    throw new Error('Durasi live minimum/maksimum tidak valid. Pastikan minimum ≥ 1 menit, maksimum ≥ minimum, dan maksimum ≤ 1440 menit.');
  }
  const minDur = Math.floor(minDurMasuk);
  const maxDur = Math.floor(maxDurMasuk);
  const mulai = String(b.mulai || '').trim();
  const selesai = String(b.selesai || '').trim();
  if (!/^\d{2}:\d{2}$/.test(mulai) || !/^\d{2}:\d{2}$/.test(selesai)) throw new Error('Jam tidak sah');

  const [h1, m1] = mulai.split(':').map(Number);
  const [h2, m2] = selesai.split(':').map(Number);
  let totalMenit = (h2 * 60 + m2) - (h1 * 60 + m1);
  if (totalMenit <= 0) totalMenit += 24 * 60;
  // Pastikan minimal 1 jam
  if (totalMenit < 60) totalMenit = 60;

  // Ambil N master video (acak dari daftar)
  const masters = videos.slice();
  for (let i = masters.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [masters[i], masters[j]] = [masters[j], masters[i]];
  }
  const masterList = masters.slice(0, master);
  if (!masterList.length) throw new Error('Tidak ada master video');

  // Jumlah putaran = jumlahEvent / master. Durasi live tidak boleh dipotong mengikuti sisa jendela jadwal.
  const putaran = Math.ceil(jumlahEvent / masterList.length);
  if (totalMenit < putaran) throw new Error('Rentang jam terlalu pendek untuk jumlah putaran');

  // Hapus jadwal lama
  const lama = daftarAutoHarian().filter(j => j.channelId === String(b.channelId));
  for (const j of lama) { try { jadwalMod.hapus(j.id); } catch (_) {} }

  // Durasi live tiap event diacak sesuai batas yang dipilih pengguna.
  const hasil = [];
  const mulaiAbsolut = h1 * 60 + m1;
  const selesaiAbsolut = mulaiAbsolut + totalMenit;
  const spintax = require('../inti/spintax');
  let nomor = 0;
  const hariIni = jadwalMod.stempelWIB().slice(0, 10);
  let cursor = mulaiAbsolut;

  // CONCURRENT: 5 live mulai hampir bersamaan (geser 5 menit)
  // Catatan: YouTube hanya izinkan 1 live aktif per channel.
  // Yang lain akan dijadwalkan tapi mungkin ditolak YouTube.
  for (let p = 0; p < putaran && cursor < selesaiAbsolut; p++) {
    const sisaWaktu = selesaiAbsolut - cursor;
    const sisaPutaran = putaran - p;
    const targetDur = Math.max(minDur, Math.floor(sisaWaktu / sisaPutaran));

    for (let m = 0; m < masterList.length && nomor < jumlahEvent; m++) {
      nomor++;
      const offset = m * geser;
      const mulaiMenitAbsolut = cursor + offset;
      if (mulaiMenitAbsolut >= selesaiAbsolut) break;
      const hariTambah = Math.floor(mulaiMenitAbsolut / (24 * 60));
      const menitDalamHari = mulaiMenitAbsolut % (24 * 60);
      const jam = String(Math.floor(menitDalamHari / 60)).padStart(2, '0') + ':' + String(menitDalamHari % 60).padStart(2, '0');
      const d = new Date(hariIni + 'T00:00:00');
      d.setDate(d.getDate() + hariTambah);
      const tgl = d.toISOString().slice(0, 10);
      const mulaiTeks = tgl + 'T' + jam;
      // Durasi live acak HARUS selalu berada dalam batas yang dipilih pengguna.
      // Jam selesai hanya membatasi JAM MULAI event; tidak boleh memangkas durasi live.
      const durasiAcak = minDur + Math.floor(Math.random() * (maxDur - minDur + 1));
      const judulDasar = spintax.susun(String(b.judul || 'Siaran'));
      const judulNomor = String(judulDasar || '').slice(0, 100);
      const video = masterList[m];
      const sumberEvent = 'https://drive.google.com/file/d/' + video.id + '/view';
      // Assign stream key (round-robin if multiple)
      const keys = Array.isArray(b.streamKeys) ? b.streamKeys.map(k => String(k || '').trim()).filter(Boolean) : [];
      const streamKey = keys.length ? keys[(nomor - 1) % keys.length] : '';
      const data = {
        channelId: b.channelId,
        streamKey,
        judul: judulNomor,
        deskripsi: b.deskripsi || '',
        tags: b.tags || [],
        kategoriId: b.kategoriId,
        privasi: b.privasi,
        orientasi: b.orientasi,
        sumber: sumberEvent,
        berkas: '',
        mulai: mulaiTeks,
        jam,
        durasiMenit: durasiAcak,
        durasiMin: durasiAcak,
        durasiMax: durasiAcak,
        ulangHarian: true,
        loop: b.loop !== false,
        thumbnail: b.thumbnail || null,
        autoSubtitle: !!b.autoSubtitle,
        perpanjangPenonton: !!b.perpanjangPenonton,
        madeWithAI: !!b.madeWithAI
      };
      const row = jadwalMod.tambah(data);
      hasil.push({ id: row && row.id, jam, durasi: durasiAcak, video: video.nama, putaran: p + 1 });
    }
    // Putaran berikutnya mulai setelah target durasi putaran ini
    cursor += targetDur;
  }
  // Opsi 3 hanya simpan jadwal, tidak buat event YouTube (seperti Opsi 1)
  res.json({ ok: true, hasil, jumlah: hasil.length });
}));

router.post('/auto-live/acak', bungkus(async (req, res) => {
  const b = req.body || {};
  if (!b.channelId) throw new Error('Pilih channel dulu');
  const jamList = Array.isArray(b.jamList) ? b.jamList.filter(Boolean) : [];
  if (!jamList.length) throw new Error('Isi jam dasar dulu');
  const minEvent = Math.max(1, Math.min(jamList.length, Number(b.minEvent) || 1));
  const maxEvent = Math.max(minEvent, Math.min(jamList.length, Number(b.maxEvent) || jamList.length));
  const acakMenit = Math.max(0, Math.min(30, Number(b.acakMenit) || 0));
  const geser = Math.max(1, Math.min(60, Number(b.geser) || 5));
  const jumlahPerJam = Math.max(1, Math.min(10, Number(b.jumlahPerJam) || 1));
  const minVisitor = Math.max(1, Math.min(100, Number(b.minVisitor) || 2));
  const extendMenit = Math.max(15, Math.min(240, Number(b.extendMenit) || 60));
  const streamKeys = Array.isArray(b.streamKeys) ? b.streamKeys.map(k => String(k || '').trim()).filter(Boolean) : [];
  const acakDurasiUnik = !!b.acakDurasiUnik;
  const minDurAcak = Math.max(1, Math.min(1440, Number(b.durasiMinAcak) || Number(b.durasiMin) || 5));
  const maxDurAcak = Math.max(minDurAcak, Math.min(1440, Number(b.durasiMaxAcak) || Number(b.durasiMax) || 30));

  // Hapus jadwal lama channel ini
  const lama = daftarAutoHarian().filter(j => j.channelId === String(b.channelId));
  for (const j of lama) {
    try { jadwalMod.hapus(j.id); } catch (_) {}
  }

  // Kumpulkan daftar video & gambar untuk di-shuffle unik
  let daftarVideo = [];
  let daftarGambar = [];
  try {
    const sumber = String(b.sumber || '').trim();
    const berkas = String(b.berkas || '').trim();
    const aset = require('../inti/aset');
    const fs = require('fs');
    const path = require('path');

    // 1. Ambil dari folder aset channel (paling umum)
    try {
      let nama = '';
      try {
        const rs = db.getDB().exec('SELECT name FROM channels WHERE id = ? LIMIT 1', [String(b.channelId)]);
        if (rs.length && rs[0].values.length) nama = String(rs[0].values[0][0] || '');
      } catch (_) {}
      const dir = aset.folderKanalId(b.channelId, nama, false);
      if (fs.existsSync(dir)) {
        for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!f.isFile() || f.name.startsWith('.')) continue;
          const jenis = aset.jenisBerkas ? aset.jenisBerkas(f.name) : (/\.(mp4|mkv|mov|avi|webm|flv|m4v)$/i.test(f.name) ? 'video' : 'gambar');
          if (jenis === 'video') daftarVideo.push(f.name);
          else if (jenis === 'gambar') daftarGambar.push(f.name);
        }
      }
    } catch (e) { console.log('[acak] aset channel:', e.message); }

    // 2. Kalau sumber GDrive folder
    if (sumber && /\/folders\//i.test(sumber)) {
      try {
        const gdrive = require('../inti/gdrive');
        const list = await gdrive.daftarFolderGDrive(sumber, { hanyaGambar: false, maks: 500 });
        const extra = (list || []).map(x => x.nama || x.name).filter(n => /\.(mp4|mkv|webm|mov|avi|m4v|flv|wmv|mpeg|mpg)$/i.test(n));
        daftarVideo = daftarVideo.concat(extra.filter(n => !daftarVideo.includes(n)));
      } catch (e) { console.log('[acak] gdrive video:', e.message); }
    }

    // 3. Thumbnail folder
    const th = b.thumbnail || {};
    if (th.tautan && /\/folders\//i.test(th.tautan)) {
      try {
        const gdrive = require('../inti/gdrive');
        const list = await gdrive.daftarFolderGDrive(th.tautan, { hanyaGambar: true, maks: 500 });
        const extra = (list || []).map(x => x.nama || x.name).filter(Boolean);
        daftarGambar = daftarGambar.concat(extra.filter(n => !daftarGambar.includes(n)));
      } catch (e) {}
    } else if (th.folder && fs.existsSync(th.folder)) {
      try {
        for (const f of fs.readdirSync(th.folder)) {
          if (/\.(jpe?g|png|webp|gif)$/i.test(f)) daftarGambar.push(f);
        }
      } catch (_) {}
    }

    // Filter ketat: hanya ekstensi yang benar
    const isVideo = (n) => /\.(mp4|mkv|webm|mov|avi|m4v|flv|wmv|mpeg|mpg)$/i.test(String(n || ''));
    const isGambar = (n) => /\.(jpe?g|png|webp|gif|bmp)$/i.test(String(n || ''));
    daftarVideo = daftarVideo.filter(isVideo);
    daftarGambar = daftarGambar.filter(isGambar);

    console.log('[acak] video murni:', daftarVideo.length, 'gambar murni:', daftarGambar.length);
  } catch (e) {
    console.log('[acak] gagal kumpulkan file:', e.message);
  }

  function shuffle(arr) {
    const s = [...arr];
    for (let i = s.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [s[i], s[j]] = [s[j], s[i]];
    }
    return s;
  }
  const antrianVideo = shuffle(daftarVideo);
  const antrianGambar = shuffle(daftarGambar);
  let idxV = 0, idxG = 0;

  let durasiUnikList = [];
  let durasiIdx = 0;
  if (typeof acakDurasiUnik !== 'undefined' && acakDurasiUnik) {
    const possible = [];
    for (let d = minDurAcak; d <= maxDurAcak; d++) possible.push(d);
    for (let i = possible.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [possible[i], possible[j]] = [possible[j], possible[i]];
    }
    const totalEvents = jamList.length * jumlahPerJam;
    while (durasiUnikList.length < totalEvents) {
      durasiUnikList = durasiUnikList.concat(possible.slice());
    }
    durasiUnikList = durasiUnikList.slice(0, totalEvents);
  }

  const hasil = [];
  let keyIndex = 0;
  for (let i = 0; i < jamList.length; i++) {
    const baseJam = jamList[i];
    const [hhStr, mmStr] = baseJam.split(':');
    let baseTotal = (parseInt(hhStr, 10) * 60) + parseInt(mmStr, 10);
    for (let n = 0; n < jumlahPerJam; n++) {
      const totalMenit = baseTotal + (n * geser);
      const hh = Math.floor(totalMenit / 60) % 24;
      const mm = totalMenit % 60;
      const jam = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
      const mulai = jadwalMod.waktuMulaiHarian ? jadwalMod.waktuMulaiHarian(jam) : (jadwalMod.stempelWIB().slice(0, 10) + 'T' + jam);
      const streamKey = streamKeys.length ? streamKeys[keyIndex % streamKeys.length] : '';
      keyIndex++;

      // Assign video & gambar unik
      let videoNama = '';
      let gambarNama = '';
      if (antrianVideo.length) {
        videoNama = antrianVideo[idxV % antrianVideo.length];
        idxV++;
      }
      if (antrianGambar.length) {
        gambarNama = antrianGambar[idxG % antrianGambar.length];
        idxG++;
      }

      const data = {
        channelId: b.channelId,
        judul: b.judul || 'Siaran',
        deskripsi: b.deskripsi || '',
        tags: b.tags || [],
        kategoriId: b.kategoriId,
        privasi: b.privasi,
        orientasi: b.orientasi,
        sumber: b.sumber || '',
        berkas: b.berkas || '',
        videoNama,
        gambarNama,
        mulai,
        jam,
        durasiMenit: acakDurasiUnik ? (durasiUnikList[durasiIdx % durasiUnikList.length] || minDurAcak) : (Number(b.durasiMenit) || Number(b.durasiMin) || 120),
        durasiMin: acakDurasiUnik ? 0 : (Number(b.durasiMin) || 0),
        durasiMax: acakDurasiUnik ? 0 : (Number(b.durasiMax) || 0),
        ulangHarian: true,
        loop: false, // lebih aman
        thumbnail: b.thumbnail || null,
        autoSubtitle: !!b.autoSubtitle,
        perpanjangPenonton: !!b.perpanjangPenonton,
        acakHarian: true,
        streamKey,
        subtitleJudul: b.subtitleJudul || '',
        subtitleDeskripsi: b.subtitleDeskripsi || '',
        verticalStyle: b.verticalStyle || 'blur',
        madeWithAI: !!b.madeWithAI
      };
      const row = jadwalMod.tambah(data);
      hasil.push(row);
      if (typeof durasiIdx !== 'undefined') durasiIdx++;
    }
  }

  // Simpan pengaturan acak + stream keys di channel settings
  const settings = {
    ...(await (async () => {
      try {
        const rs = db.getDB().exec('SELECT settings_json FROM live_channel_settings WHERE channel_id = ? LIMIT 1', [String(b.channelId)]);
        if (rs.length && rs[0].values.length) return JSON.parse(rs[0].values[0][0] || '{}') || {};
      } catch (_) {}
      return {};
    })()),
    acakHarian: true,
    // Live abadi: 1 livestream online terus selama server hidup (jadwal acak tetap jalan)
    ...(b.liveAbadi === undefined ? {} : { liveAbadi: !!b.liveAbadi }),
    acakDurasiUnik,
    minDurAcak: acakDurasiUnik ? minDurAcak : undefined,
    maxDurAcak: acakDurasiUnik ? maxDurAcak : undefined,
    minEvent,
    maxEvent,
    acakMenit,
    geser,
    jumlahPerJam,
    minVisitor,
    extendMenit,
    streamKeys,
    jamList: jamList.slice(),
    // also store under the names the frontend expects for reload
    acakMinEvent: minEvent,
    acakMaxEvent: maxEvent,
    acakGeser: geser,
    acakJumlahPerJam: jumlahPerJam,
    acakMinVisitor: minVisitor,
    acakExtendMenit: extendMenit,
    acakStreamKeys: streamKeys
  };
  db.getDB().run(`INSERT INTO live_channel_settings (channel_id, settings_json, updated_at) VALUES (?, ?, datetime('now'))
    ON CONFLICT(channel_id) DO UPDATE SET settings_json=excluded.settings_json, updated_at=excluded.updated_at`,
    [String(b.channelId), JSON.stringify(settings)]);
  db.saveDB();
  try { jadwalMod.sinkronLiveAbadi(); } catch (_) {}

  res.json({ ok: true, jumlah: hasil.length, liveAbadi: !!settings.liveAbadi, minEvent, maxEvent, acakMenit, streamKeys: streamKeys.length });
}));

router.post('/auto-live/rantai', bungkus(async (req, res) => {
  const b = req.body || {};
  if (!b.channelId) throw new Error('Pilih channel dulu');
  const mulai = String(b.mulai || '').trim();
  const selesai = String(b.selesai || '').trim();
  const jumlah = Math.max(2, Math.min(50, Number(b.jumlah) || 0));
  if (!/^\d{2}:\d{2}$/.test(mulai) || !/^\d{2}:\d{2}$/.test(selesai)) {
    throw new Error('Jam mulai/selesai tidak sah');
  }

  // Hitung total menit dalam rentang
  const [h1, m1] = mulai.split(':').map(Number);
  const [h2, m2] = selesai.split(':').map(Number);
  let totalMenit = (h2 * 60 + m2) - (h1 * 60 + m1);
  if (totalMenit <= 0) totalMenit += 24 * 60;
  // Pastikan minimal 1 jam
  if (totalMenit < 60) totalMenit = 60; // lewat tengah malam
  if (totalMenit < jumlah * 10) throw new Error('Rentang terlalu pendek untuk jumlah event');

  // Hapus jadwal harian lama channel ini
  const lama = daftarAutoHarian().filter(j => j.channelId === String(b.channelId));
  for (const j of lama) {
    try { jadwalMod.hapus(j.id); } catch (_) {}
  }

  // Bagi total menit jadi N durasi acak (min 15, sisanya longgar)
  const minDur = 15;
  let sisa = totalMenit;
  const durasiList = [];
  for (let i = 0; i < jumlah; i++) {
    const sisaSlot = jumlah - i;
    const maxBoleh = Math.max(minDur, sisa - (sisaSlot - 1) * minDur);
    const d = minDur + Math.floor(Math.random() * Math.max(1, maxBoleh - minDur + 1));
    durasiList.push(Math.min(d, maxBoleh));
    sisa -= durasiList[durasiList.length - 1];
  }
  // Kalau masih sisa, tambahkan ke event terakhir
  if (sisa > 0) durasiList[durasiList.length - 1] += sisa;

  // Buat jadwal berantai
  const hasil = [];
  let cursor = h1 * 60 + m1;
  const sumber = String(b.sumber || '').trim();
  const berkas = String(b.berkas || '').trim();
  if (!sumber && !berkas) throw new Error('Sumber video wajib diisi');

  for (let i = 0; i < jumlah; i++) {
    const jam = String(Math.floor(cursor / 60) % 24).padStart(2, '0') + ':' + String(cursor % 60).padStart(2, '0');
    const mulaiTeks = jadwalMod.stempelWIB().slice(0, 10) + 'T' + jam;
    const nomor = i + 1;
    const spintax = require('../inti/spintax');
    const judulDasar = spintax.susun(String(b.judul || 'Siaran'));
    const judulNomor = String(judulDasar || '').slice(0, 100);
    const data = {
      channelId: b.channelId,
      judul: judulNomor,
      deskripsi: b.deskripsi || '',
      tags: b.tags || [],
      kategoriId: b.kategoriId,
      privasi: b.privasi,
      orientasi: b.orientasi,
      sumber, berkas,
      mulai: mulaiTeks,
      jam,
      durasiMenit: durasiList[i],
      durasiMin: durasiList[i],
      durasiMax: durasiList[i],
      ulangHarian: true,
      loop: b.loop !== false,
      thumbnail: b.thumbnail || null,
      autoSubtitle: !!b.autoSubtitle,
      perpanjangPenonton: !!b.perpanjangPenonton,
      subtitleJudul: b.subtitleJudul || '',
      subtitleDeskripsi: b.subtitleDeskripsi || '',
      verticalStyle: b.verticalStyle || 'blur',
      madeWithAI: !!b.madeWithAI
    };
    const row = jadwalMod.tambah(data);
    // Buat event YouTube juga
    let ytEvent = null;
    try {
      const liveMod = require('../inti/live');
      const d = jadwalMod.dariWIB(mulaiTeks);
      if (d) {
        // Pastikan thumbnail ikut dipasang (GDrive atau lokal)
        let thumbPakai = data.thumbnail || null;
        if (thumbPakai && (thumbPakai.mode === 'folder' || thumbPakai.mode === 'gdrive-folder')) {
          // Biarkan thumb.js yang memilih gambar saat pasang
        }
        const br = await liveMod.siapkanSiaranOtomatis(b.channelId, {
          judul: data.judul, // sudah bernomor (1|judul, 2|judul, ...)
          deskripsi: data.deskripsi,
          tags: data.tags,
          kategoriId: data.kategoriId,
          privasi: data.privasi,
          orientasi: data.orientasi,
          thumbnail: thumbPakai,
          scheduledStartTime: d.toISOString(),
          autoMulai: true,
          autoStop: true,
          madeWithAI: !!data.madeWithAI
        });
        ytEvent = {
          broadcastId: br.broadcastId,
          streamId: br.streamId,
          rtmpUrl: br.rtmpUrl,
          streamKey: br.streamKey,
          watchUrl: br.watchUrl,
          dibuat: Date.now(),
          ...jadwalMod.infoThumbEvent(thumbPakai, br)
        };
        if (row && row.id) jadwalMod.setYoutubeEvent(row.id, ytEvent);
      }
    } catch (e) {
      logbuf.galat('jadwal', `Rantai: gagal buat event YouTube untuk ${jam}: ${e.message}`);
    }
    hasil.push({ id: row && row.id, jam, durasi: durasiList[i], youtube: !!ytEvent, watchUrl: ytEvent && ytEvent.watchUrl });
    cursor += durasiList[i];
  }

  // Aktifkan channel supaya batch harian lanjut membuat event besok
  try { jadwalMod.aktifkanEventChannel(b.channelId); } catch (_) {}

  res.json({ ok: true, hasil, totalMenit, jumlah });
}));

router.post('/auto-live', bungkus(async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.channelId) throw new Error('Pilih channel dulu');
    const sumber = String(b.sumber || '').trim();
    const berkas = String(b.berkas || '').trim();
    if (!sumber && !berkas) throw new Error('Sumber video wajib diisi (berkas PC atau tautan Google Drive)');
    if (berkas) pastikanBerkasMilikChannel(b.channelId, berkas, 'Berkas video');
    if (b.thumbnail?.berkas) pastikanBerkasMilikChannel(b.channelId, b.thumbnail.berkas, 'Thumbnail');
    if (b.thumbnail?.folder) pastikanFolderMilikChannel(b.channelId, b.thumbnail.folder, 'Folder thumbnail');

    const jamListMentah = Array.isArray(b.jamList) && b.jamList.length
      ? b.jamList
      : String(b.jam || '').split(/[,;\s]+/).filter(Boolean);
    const jamUnik = [...new Set(jamListMentah.map(j => String(j).trim().slice(0, 5)).filter(j => /^\d{2}:\d{2}$/.test(j)))];
    if (!jamUnik.length) throw new Error('Jam mulai tidak sah (pakai format HH:MM)');

    const hasilSemua = [];
    const lama = daftarAutoHarian().filter(j => j.channelId === String(b.channelId));
    const dipakai = new Set();

    // Jika sumbernya folder GDrive, ambil daftar video & gambar lalu acak per jam
    let daftarVideo = [], daftarGambar = [];
    const sumberFolder = /\/folders\//i.test(sumber);
    const thumbFolder = b.thumbnail && (b.thumbnail.mode === 'gdrive-folder') && b.thumbnail.tautan;
    if (sumberFolder || thumbFolder) {
      try {
        if (sumberFolder) {
          const semua = await gdrive.daftarFolderGDrive(sumber, { hanyaGambar: false, maks: 200 });
          daftarVideo = semua.filter(f => /\.(mp4|mkv|webm|mov|avi|m4v)$/i.test(f.nama || ''));
        }
        if (thumbFolder) {
          const semuaG = await gdrive.daftarFolderGDrive(b.thumbnail.tautan, { hanyaGambar: false, maks: 200 });
          daftarGambar = semuaG.filter(f => /\.(jpe?g|png|webp|gif|bmp)$/i.test(f.nama || ''));
        }
      } catch (e) {
        // kalau gagal baca folder, lanjut tanpa acak
      }
    }

    let noEvent = 0;
    for (const jam of jamUnik) {
      noEvent++;
      const mulaiSatu = waktuMulaiHarian(jam);
      // Urut berurutan (cycle) video & gambar untuk jam ini
      let sumberJam = sumber;
      let thumbJam = b.thumbnail || null;
      if (daftarVideo.length) {
        // Maju indeks cycle per jam supaya berurutan
        const v = await gdrive.ambilBerikutnyaDariFolder(sumber, 'video');
        sumberJam = 'https://drive.google.com/file/d/' + v.id + '/view';
      }
      if (daftarGambar.length && thumbJam) {
        const g = await gdrive.ambilBerikutnyaDariFolder(b.thumbnail.tautan, 'gambar');
        thumbJam = { ...thumbJam, mode: 'gdrive-file', tautan: 'https://drive.google.com/file/d/' + g.id + '/view' };
      }
      const judulDasar = String(b.judul || 'Siaran harian');
      const judulNomor = String(judulDasar || '').slice(0, 100);
      const isi = {
        channelId: String(b.channelId),
        judul: judulNomor,
        deskripsi: String(b.deskripsi || ''),
        tags: Array.isArray(b.tags) ? b.tags : String(b.tags || '').split(',').filter(Boolean),
        kategoriId: String(b.kategoriId || '10'),
        privasi: String(b.privasi || 'unlisted'),
        orientasi: String(b.orientasi || 'horizontal'),
        sumber: sumberJam, berkas,
        mulai: mulaiSatu,
        jam,
        durasiMenit: Number(b.durasiMenit) || Number(b.durasiMin) || 120,
        durasiMin: Number(b.durasiMin) || 0,
        durasiMax: Number(b.durasiMax) || 0,
        ulangHarian: true,
        loop: true,
        aktif: true,
        thumbnail: thumbJam,
        madeWithAI: !!b.madeWithAI,
        autoSubtitle: !!b.autoSubtitle,
        perpanjangPenonton: !!b.perpanjangPenonton,
        subtitleJudul: String(b.subtitleJudul || ''),
        subtitleDeskripsi: String(b.subtitleDeskripsi || ''),
        verticalStyle: String(b.verticalStyle || 'blur')
      };
      const cocok = lama.find(j => (j.jam || (j.mulai || '').slice(11, 16)) === jam && !dipakai.has(j.id));
      let hasil;
      if (cocok) {
        dipakai.add(cocok.id);
        hasil = jadwalMod.ubah(cocok.id, isi);
      } else {
        hasil = jadwalMod.tambah(isi);
      }
      hasilSemua.push(hasil);
    }
    for (const sisa of lama) {
      if (!dipakai.has(sisa.id)) {
        try { jadwalMod.hapus(sisa.id); } catch (_) {}
      }
    }
    logbuf.sukses('jadwal', `Auto live harian disimpan: channel ${b.channelId} tiap hari ${jamUnik.join(', ')} WIB`);

    // Jika diminta buatEvent, buat broadcast terjadwal di YouTube Studio sekarang
    const buatEvent = !!b.buatEvent;
    const eventHasil = [];
    if (buatEvent) {
      // Hanya aktifkan event untuk channel ini saja
      jadwalMod.aktifkanEventChannel(b.channelId);
      const liveMod = require('../inti/live');
      let noEvent = 1;
      const spintax = require('../inti/spintax');
      for (const j of hasilSemua) {
        try {
          // Baca ulang dari DB supaya tidak dobel (baik di server maupun YouTube)
          const fresh = jadwalMod.cari(j.id);
          const existing = (fresh && fresh.youtubeEvent) || j.youtubeEvent;
          if (existing && existing.broadcastId) {
            logbuf.info('jadwal', `Lewati ${j.id} (${j.jam}): sudah ada event ${existing.broadcastId}`);
            eventHasil.push({ id: j.id, jam: j.jam, broadcastId: existing.broadcastId, watchUrl: existing.watchUrl, sudahAda: true });
            noEvent++;
            continue;
          }
          // Selesaikan spintax dulu, baru tambah nomor
          const judulSpin = spintax.susun(String(j.judul || 'Siaran'));
          const judulNomor = String(judulSpin || '').slice(0, 100);
          // Pastikan waktu mulai di masa depan (minimal 2 menit dari sekarang)
          const dMulai = jadwalMod.dariWIB(j.mulai);
          if (!dMulai || dMulai.getTime() < Date.now() + 120000) {
            // Kalau sudah lewat, geser ke besok
            const besok = jadwalMod.tambahHari(j.mulai);
            const dBesok = jadwalMod.dariWIB(besok);
            if (dBesok) {
              logbuf.info('jadwal', `Jam ${j.jam} sudah lewat, event dibuat untuk besok`);
            }
          }
          const waktuISO = (dMulai && dMulai.getTime() > Date.now() + 60000)
            ? dMulai.toISOString()
            : new Date(Date.now() + 5 * 60000).toISOString(); // minimal 5 menit dari sekarang
          const br = await liveMod.siapkanSiaranOtomatis(j.channelId, {
            judul: judulNomor,
            deskripsi: j.deskripsi,
            tags: j.tags,
            kategoriId: j.kategoriId,
            privasi: j.privasi,
            orientasi: j.orientasi,
            thumbnail: j.thumbnail,
            scheduledStartTime: waktuISO,
            autoMulai: true,
            autoStop: true,
            madeWithAI: !!j.madeWithAI
          });
          const event = {
            broadcastId: br.broadcastId,
            streamId: br.streamId,
            rtmpUrl: br.rtmpUrl,
            streamKey: br.streamKey,
            watchUrl: br.watchUrl,
            dibuat: Date.now(),
            ...jadwalMod.infoThumbEvent(j.thumbnail, br)
          };
          jadwalMod.setYoutubeEvent(j.id, event);
          eventHasil.push({ id: j.id, jam: j.jam, broadcastId: br.broadcastId, watchUrl: br.watchUrl });
          logbuf.sukses('jadwal', `Event YouTube dibuat untuk jadwal ${j.id} (${j.jam}) → ${br.broadcastId}`);
          noEvent++;
        } catch (e) {
          const msg = e.message || String(e);
          logbuf.galat('jadwal', `Gagal buat event YouTube untuk ${j.id}: ${msg}`);
          console.error('[EVENT]', j.id, msg, e.body || '');
          eventHasil.push({ id: j.id, jam: j.jam, galat: msg });
        }
      }
    }

    const scopedDaftar = daftarAutoHarian().filter(j => String(j.channelId || '') === String(b.channelId));
    res.json({ 
      ok: true, 
      jadwal: hasilSemua[0], 
      jamList: jamUnik, 
      channelId: String(b.channelId), 
      daftar: scopedDaftar, 
      ringkas: jadwalMod.ringkas(), 
      event: eventHasil,
      debug: { buatEvent, jumlahJadwal: hasilSemua.length, jumlahEvent: eventHasil.length }
    });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
}));

router.put('/auto-live/:id/settings', (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const lama = jadwalMod.cari(id);
    if (!lama) return res.status(404).json({ ok: false, error: 'Jadwal sumber tidak ditemukan' });
    const b = req.body || {};
    if (b.channelId && String(b.channelId) !== String(lama.channelId)) {
      throw new Error('Jadwal sumber tidak boleh dipindahkan ke channel lain.');
    }
    let berkas = String(b.berkas || '').trim();
    // Jika hanya nama berkas (tanpa path), resolve ke folder aset channel (format Nama__ID)
    if (berkas && !berkas.includes('/') && !berkas.includes('\\')) {
      try {
        const aset = require('../inti/aset');
        const p = require('path');
        const fs = require('fs');
        let namaCh = '';
        const rs = db.getDB().exec('SELECT name FROM channels WHERE id = ? LIMIT 1', [String(lama.channelId || '')]);
        if (rs.length && rs[0].values.length) namaCh = String(rs[0].values[0][0] || '');
        const dir = aset.folderKanalId(lama.channelId, namaCh, false);
        if (dir) {
          const full = p.join(dir, berkas);
          if (fs.existsSync(full)) {
            berkas = full;
          } else {
            // Coba cari file dengan nama yang sama di dalam folder (case-insensitive)
            try {
              const files = fs.readdirSync(dir);
              const found = files.find(f => f.toLowerCase() === berkas.toLowerCase());
              if (found) berkas = p.join(dir, found);
            } catch (_) {}
          }
        }
      } catch (_) {}
    }
    if (berkas) {
      try {
        pastikanBerkasMilikChannel(lama.channelId, berkas, 'Berkas video');
      } catch (err) {
        // Jika file tidak ditemukan di folder aset, tetap simpan nama berkasnya
        // (sistem live akan mencoba resolve lagi saat mulai siaran)
        if (!String(err.message || '').includes('tidak ditemukan')) throw err;
      }
    }

    if (b.thumbnail && b.thumbnail.berkas) {
      let thBerkas = String(b.thumbnail.berkas).trim();
      if (thBerkas && !thBerkas.includes('/') && !thBerkas.includes('\\')) {
        try {
          const aset = require('../inti/aset');
          let namaCh = '';
          const rs = db.getDB().exec('SELECT name FROM channels WHERE id = ? LIMIT 1', [String(lama.channelId || '')]);
          if (rs.length && rs[0].values.length) namaCh = String(rs[0].values[0][0] || '');
          const dir = aset.folderKanalId(lama.channelId, namaCh, false);
          if (dir) thBerkas = require('path').join(dir, thBerkas);
          b.thumbnail.berkas = thBerkas;
        } catch (_) {}
      }
      if (b.thumbnail.berkas) {
        try {
          pastikanBerkasMilikChannel(lama.channelId, b.thumbnail.berkas, 'Thumbnail');
        } catch (err) {
          if (!String(err.message || '').includes('tidak ditemukan')) throw err;
        }
      }
    }
    if (b.thumbnail?.folder) pastikanFolderMilikChannel(lama.channelId, b.thumbnail.folder, 'Folder thumbnail');
    const hasil = jadwalMod.ubahSetelan(id, {
      judul: b.judul,
      deskripsi: b.deskripsi,
      tags: b.tags,
      kategoriId: b.kategoriId,
      privasi: b.privasi,
      orientasi: b.orientasi,
      sumber: b.sumber,
      berkas,
      durasiMenit: b.durasiMenit,
      durasiMin: b.durasiMin,
      durasiMax: b.durasiMax,
      loop: b.loop,
      thumbnail: Object.prototype.hasOwnProperty.call(b, 'thumbnail') ? b.thumbnail : { mode: '' },
      autoSubtitle: b.autoSubtitle,
      perpanjangPenonton: b.perpanjangPenonton,
      subtitleJudul: b.subtitleJudul,
      subtitleDeskripsi: b.subtitleDeskripsi,
      verticalStyle: b.verticalStyle
    });

    // Update video_nama & gambar_nama supaya tampilan langsung berubah
    try {
      const p = require('path');
      const videoNamaBaru = berkas ? p.basename(berkas) : '';
      const gambarNamaBaru = (b.thumbnail && b.thumbnail.berkas) ? p.basename(b.thumbnail.berkas) : '';
      if (videoNamaBaru || gambarNamaBaru) {
        const sets = [];
        const vals = [];
        if (videoNamaBaru) { sets.push('video_nama=?'); vals.push(videoNamaBaru); }
        if (gambarNamaBaru) { sets.push('gambar_nama=?'); vals.push(gambarNamaBaru); }
        if (sets.length) {
          vals.push(id);
          db.getDB().run('UPDATE live_jadwal SET ' + sets.join(', ') + ' WHERE id=?', vals);
          db.saveDB();
        }
      }
    } catch (_) {}

    res.json({ ok: true, jadwal: hasil, channelId: String(lama.channelId) });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/auto-live/:id/aktif', (req, res) => {
  try {
    const j = jadwalMod.setAktif(req.params.id, !!(req.body || {}).aktif);
    if (!j) return res.status(404).json({ ok: false, error: 'Auto live tidak ditemukan' });
    res.json({ ok: true, jadwal: j, daftar: daftarAutoHarian().filter(x => String(x.channelId || '') === String(j.channelId || '')), ringkas: jadwalMod.ringkas() });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/auto-live/distribusi-key', (req, res) => {
  try {
    const b = req.body || {};
    const cid = String(b.channelId || '').trim();
    const keys = Array.isArray(b.streamKeys) ? b.streamKeys.filter(k => k && k.trim()) : [];
    if (!cid) throw new Error('channelId wajib');
    if (!keys.length) throw new Error('streamKeys kosong');
    const jadwal = daftarAutoHarian().filter(j => String(j.channelId) === cid);
    let jumlah = 0;
    jadwal.forEach((j, i) => {
      const key = keys[i % keys.length];
      db.getDB().run('UPDATE live_jadwal SET stream_key=? WHERE id=?', [key, j.id]);
      jumlah++;
    });
    db.saveDB();
    res.json({ ok: true, jumlah, keys: keys.length });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post('/auto-live/:id/stream-key', (req, res) => {
  try {
    const id = req.params.id;
    const key = String((req.body || {}).streamKey || '').trim();
    db.getDB().run('UPDATE live_jadwal SET stream_key=? WHERE id=?', [key, id]);
    db.saveDB();
    res.json({ ok: true, id, streamKey: key });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.delete('/auto-live/:id', (req, res) => {
  try {
    jadwalMod.hapus(req.params.id);
    res.json({ ok: true, daftar: req.body && req.body.channelId ? daftarAutoHarian().filter(x => String(x.channelId || '') === String(req.body.channelId)) : daftarAutoHarian(), ringkas: jadwalMod.ringkas() });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// Salin hanya di dalam CHANNEL YANG SAMA. Auto-live antar-channel sengaja dipisahkan.
router.post('/auto-live/:id/salin', (req, res) => {
  try {
    const b = req.body || {};
    if ((b.sasaran || 'jam') !== 'jam') throw new Error('Auto live harian tiap channel berdiri sendiri; penyalinan antar-channel dinonaktifkan.');
    const hasil = jadwalMod.salinKeSemua(req.params.id, {
      sasaran: 'jam',
      folder: b.folder,
      folderVideo: b.folderVideo,
      folderGambar: b.folderGambar
    });
    const daftar = daftarAutoHarian().filter(x => String(x.channelId || '') === String(hasil.channelId || ''));
    res.json({
      ok: true,
      ...hasil,
      daftar,
      ringkas: jadwalMod.ringkas()
    });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

// Jalankan pemeriksaan jadwal SEKARANG (tombol "Periksa Sekarang" di UI).
router.post('/jadwal/periksa', async (req, res) => {
  try {
    const hasil = await jadwalMod.periksaSekarang();
    res.json({ ok: true, hasil, jadwal: jadwalMod.daftar(), ringkas: jadwalMod.ringkas() });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

module.exports = router;
