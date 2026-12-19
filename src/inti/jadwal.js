/**
 * Jadwal siaran otomatis — item 5.
 *
 * Permintaan user: "tambahkan sistem jadwal start dan stop otomatis sesuai
 * mau durasi berapa begitu".
 *
 * Cara kerja:
 *  1. User membuat jadwal: channel + sumber video + jam mulai + durasi
 *     (menit). Bisa juga "ulang harian" supaya jalan tiap hari di jam itu.
 *  2. Penjadwal (dipanggil server tiap 20 detik) memeriksa jadwal yang
 *     sudah jatuh tempo → memanggil live.mulaiLive().
 *  3. Setelah durasi habis → live.hentikanLive() otomatis.
 *  4. `sekali` (tanpa ulang harian) dimatikan setelah dipakai; `harian`
 *     dijadwalkan ulang untuk hari berikutnya.
 *
 * Semua waktu dihitung memakai zona WIB (UTC+7) supaya konsisten dengan
 * penjadwal analytic — user berada di Indonesia dan mengisi jam WIB.
 */

const fs = require('fs');
const path = require('path');
const db = require('./db');
const logbuf = require('./logbuf');

const EKSTENSI_VIDEO = new Set(['.mp4', '.mkv', '.mov', '.webm', '.avi', '.m4v', '.flv', '.ts', '.m2ts']);
const EKSTENSI_GAMBAR = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);

function folderUnggahan() {
  try {
    const panel = require('./panel');
    const k = panel.bacaKonfig ? panel.bacaKonfig() : {};
    const nama = (k && k.folderUnggahan) || 'unggahan';
    const dir = path.isAbsolute(nama) ? nama : path.join(panel.AKAR || path.join(__dirname, '..', '..'), nama);
    if (fs.existsSync(dir)) return dir;
  } catch (_) {}
  const cadangan = ['/root/ytmads-web/unggahan', path.join(__dirname, '..', '..', 'unggahan')];
  for (const d of cadangan) {
    try { if (fs.existsSync(d)) return d; } catch (_) {}
  }
  return '/root/ytmads-web/unggahan';
}

function folderAsetChannel(channelId) {
  const cid = String(channelId || '').trim();
  if (!cid) throw new Error('Channel wajib diisi untuk folder aset.');
  let nama = '';
  try {
    const rs = db.getDB().exec('SELECT name FROM channels WHERE id = ? LIMIT 1', [cid]);
    if (rs.length && rs[0].values.length) nama = String(rs[0].values[0][0] || '');
  } catch (_) {}
  if (!nama) throw new Error('Channel tidak ditemukan.');
  const aset = require('./aset');
  return path.resolve(aset.folderKanalId(cid, nama, true));
}

function daftarAsetFolder(folder) {
  const dir = path.resolve(String(folder || folderUnggahan()));
  const video = [], gambar = [];
  if (!fs.existsSync(dir)) return { folder: dir, video, gambar };
  const jalan = [dir];
  let kedalaman = 0;
  while (jalan.length && kedalaman < 400) {
    const sekarang = jalan.shift();
    kedalaman++;
    let isi = [];
    try { isi = fs.readdirSync(sekarang, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of isi) {
      if (!e || !e.name || e.name.startsWith('.')) continue;
      const p = path.join(sekarang, e.name);
      if (e.isDirectory()) {
        if (kedalaman < 80) jalan.push(p);
        continue;
      }
      if (!e.isFile()) continue;
      let st;
      try { st = fs.statSync(p); } catch (_) { continue; }
      if (!st.size) continue;
      const ext = path.extname(e.name).toLowerCase();
      if (EKSTENSI_VIDEO.has(ext)) video.push(p);
      else if (EKSTENSI_GAMBAR.has(ext)) gambar.push(p);
    }
  }
  return { folder: dir, video, gambar };
}

function acakSatu(arr) {
  if (!arr || !arr.length) return '';
  return arr[Math.floor(Math.random() * arr.length)];
}

function pilihAcakAset(folder) {
  const d = daftarAsetFolder(folder);
  return {
    folder: d.folder,
    video: acakSatu(d.video),
    gambar: acakSatu(d.gambar),
    jumlahVideo: d.video.length,
    jumlahGambar: d.gambar.length
  };
}

function thumbAcak(folder, gambar) {
  const f = folder || folderUnggahan();
  if (gambar) return { mode: 'single', berkas: gambar, folder: f, acakVideo: true };
  return { mode: 'folder', folder: f, acakVideo: true };
}

const WIB_OFFSET_MENIT = 7 * 60;
const STATUS_SELESAI = ['selesai', 'berhenti', 'gagal', 'terputus', 'dihentikan'];

let penjadwal = null;      // heartbeat/pengaman
let penjadwalAktif = false; // HARUS di-START user sebelum jadwal boleh menyalakan live
let sesiSchedulerMulaiMs = 0; // waktu tombol START ditekan; jadwal sebelum ini tidak pernah di-catch-up
// Jika null = kompatibilitas lama (semua channel). Jika Set berisi ID, hanya
// channel tersebut yang boleh MEMULAI auto live baru pada sesi scheduler ini.
// Live yang sudah berjalan tetap dikelola sampai selesai.
let schedulerChannelIds = null;
const timerJadwal = new Map(); // id jadwal -> timer menuju waktu mulai yang tepat
const overlapSudahTrigger = new Set(); // jadwal yang sudah memicu event berikutnya
let live = null;           // lazy require (hindari siklus)

// ── Persistensi status scheduler (supaya setelah restart tetap ngelive sesuai jadwal) ──
function simpanStatusScheduler() {
  try {
    const db = require('./db');
    const aktif = penjadwalAktif ? '1' : '0';
    const channels = schedulerChannelIds ? JSON.stringify([...schedulerChannelIds]) : '';
    db.getDB().run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", ['jadwal_scheduler_aktif', aktif]);
    db.getDB().run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", ['jadwal_scheduler_channels', channels]);
    db.saveDB();
    logbuf.info('jadwal', `Status scheduler disimpan: aktif=${aktif}, channels=${channels || 'semua'}`);
  } catch (e) {
    logbuf.peringatan('jadwal', 'Gagal simpan status scheduler: ' + e.message);
  }
}

function muatStatusScheduler() {
  try {
    const db = require('./db');
    const rs = db.getDB().exec("SELECT key, value FROM settings WHERE key IN ('jadwal_scheduler_aktif', 'jadwal_scheduler_channels')");
    const map = {};
    if (rs.length && rs[0].values) {
      for (const row of rs[0].values) map[row[0]] = row[1];
    }
    const aktif = map.jadwal_scheduler_aktif === '1';
    let channels = null;
    if (map.jadwal_scheduler_channels) {
      try { channels = JSON.parse(map.jadwal_scheduler_channels); } catch (_) { channels = null; }
    }
    return { aktif, channels };
  } catch (e) {
    logbuf.peringatan('jadwal', 'Gagal muat status scheduler: ' + e.message);
    return { aktif: false, channels: null };
  }
}

function resumePenjadwalJikaAktif() {
  const status = muatStatusScheduler();
  if (!status.aktif) return false;
  logbuf.info('jadwal', 'Menemukan status scheduler aktif dari sesi sebelumnya — melanjutkan otomatis...');
  try {
    // Resume tanpa reset sesi ke "sekarang", supaya slot yang sudah lewat di-advance normal
    // (bukan di-skip karena "sebelum START").
    if (!penjadwal) mulaiPenjadwal(5000);
    if (Array.isArray(status.channels) && status.channels.length) {
      schedulerChannelIds = new Set(status.channels.map(x => String(x || '').trim()).filter(Boolean));
    } else {
      schedulerChannelIds = null;
    }
    sesiSchedulerMulaiMs = 0; // penting: 0 = bukan sesi baru, biarkan logika terlambat normal yang menangani
    penjadwalAktif = true;
    bersihkanTimerScheduler();
    periksaSekarang().catch(() => {});
    logbuf.sukses('jadwal', 'Scheduler berhasil di-resume dari status tersimpan. Akan ngelive sesuai jadwal harian.');
    return true;
  } catch (e) {
    logbuf.galat('jadwal', 'Gagal resume scheduler: ' + e.message);
    return false;
  }
}

// ── POIN 3 & 6: PENGAMAN ANTI-SIARAN-GANDA ──────────────────────────────
//  Tanpa ini, penjadwal bisa memulai DUA siaran untuk channel yang sama
//  (mis. pemeriksaan bersamaan / jadwal harian yang belum ditandai jalan),
//  dan YouTube akan menerima dua aliran sekaligus → siaran ditandai BURUK.
//  `sedangPeriksa` mencegah dua putaran pemeriksaan tumpang-tindih,
//  `sedangDimulai` mencegah satu jadwal dimulai dua kali.
let sedangPeriksa = false;
const sedangDimulai = new Set();
const coba_lagi_gagal = new Map();   // id jadwal -> waktu (ms) paling cepat boleh dicoba lagi setelah gagal mulai
const hitung_gagal = new Map();      // id jadwal -> { slot, n } jumlah gagal beruntun pada slot yang sama

// Jeda coba-ulang bertahap setelah gagal mulai (hemat kuota API: satu percobaan
// penuh = insert + stream + bind + metadata ≈ 150+ unit).
//   gagal ke-1: 20 dtk · ke-2: 45 dtk · ke-3: 90 dtk · ke-4+: 150 dtk
// Galat yang pasti terulang (token mati, kuota habis, live belum diaktifkan,
// kredensial belum diisi) TIDAK dicoba ulang dalam slot yang sama.
function jedaCobaUlangGagal(e, n) {
  const pesan = String((e && e.message) || e || '');
  const pasti = /refresh token|Belum ada token|login ulang|Client ID|belum diisi|liveStreamingNotEnabled|not enabled for live|quotaExceeded|dailyLimitExceeded|exceeded your.*quota|accessNotConfigured|API 403|Tidak ada kredensial/i.test(pesan);
  if (pasti) return 10 * 60 * 1000;   // melewati toleransi 5 menit → tidak diulang
  const bertahap = [20000, 45000, 90000, 150000][Math.min(n, 4) - 1];
  if (/userRequestsExceedRateLimit|rate limit|laju request/i.test(pesan)) return Math.max(bertahap, 60000);
  return bertahap;
}
function modulLive() {
  if (!live) live = require('./live');
  return live;
}

// ── Waktu WIB ────────────────────────────────────────────────────────
function sekarangWIB() {
  const d = new Date();
  return new Date(d.getTime() + (WIB_OFFSET_MENIT + d.getTimezoneOffset()) * 60000);
}

/** "YYYY-MM-DDTHH:MM" menurut jam WIB untuk waktu sekarang. */
function stempelWIB(d = new Date()) {
  const w = new Date(d.getTime() + (WIB_OFFSET_MENIT + d.getTimezoneOffset()) * 60000);
  const p = n => String(n).padStart(2, '0');
  return `${w.getFullYear()}-${p(w.getMonth() + 1)}-${p(w.getDate())}T${p(w.getHours())}:${p(w.getMinutes())}`;
}

/** Ubah "YYYY-MM-DDTHH:MM" (WIB) menjadi objek Date (UTC nyata). */
function dariWIB(teks) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(teks || '').trim());
  if (!m) return null;
  const [, th, bl, hri, jam, mnt] = m.map(Number);
  // Waktu WIB → UTC dengan mengurangi offset, lewat UTC Date agar bebas DST.
  return new Date(Date.UTC(th, bl - 1, hri, jam, mnt) - WIB_OFFSET_MENIT * 60000);
}

// ── Skema ────────────────────────────────────────────────────────────
function pastikanTabel() {
  try {
    db.getDB().run(`CREATE TABLE IF NOT EXISTS live_jadwal (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      judul TEXT DEFAULT '',
      deskripsi TEXT DEFAULT '',
      tags TEXT DEFAULT '',
      kategori_id TEXT DEFAULT '10',
      privasi TEXT DEFAULT 'unlisted',
      orientasi TEXT DEFAULT 'horizontal',
      sumber TEXT DEFAULT '',
      berkas TEXT DEFAULT '',
      mulai TEXT DEFAULT '',
      durasi_menit INTEGER DEFAULT 120,
      durasi_min INTEGER DEFAULT 0,
      durasi_max INTEGER DEFAULT 0,
      ulang_harian INTEGER DEFAULT 0,
      loop INTEGER DEFAULT 1,
      aktif INTEGER DEFAULT 1,
      siaran_id TEXT DEFAULT '',
      terakhir TEXT DEFAULT '',
      hasil TEXT DEFAULT '',
      thumbnail TEXT DEFAULT ''
    )`);
    // Migrasi: DB lama belum punya kolom thumbnail (poin 2).
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN thumbnail TEXT DEFAULT ''`); } catch (_) {}
    // Migrasi: POIN 4 — kolom rentang durasi untuk random end live.
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN durasi_min INTEGER DEFAULT 0`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN durasi_max INTEGER DEFAULT 0`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN jam TEXT DEFAULT ''`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN auto_subtitle INTEGER DEFAULT 0`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN perpanjang_penonton INTEGER DEFAULT 0`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN acak_harian INTEGER DEFAULT 0`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN subtitle_judul TEXT DEFAULT ''`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN subtitle_deskripsi TEXT DEFAULT ''`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN vertical_style TEXT DEFAULT 'blur'`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN made_with_ai INTEGER DEFAULT 0`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN youtube_event TEXT DEFAULT ''`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN stream_key TEXT DEFAULT ''`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN video_nama TEXT DEFAULT ''`); } catch (_) {}
    try { db.getDB().run(`ALTER TABLE live_jadwal ADD COLUMN gambar_nama TEXT DEFAULT ''`); } catch (_) {}
    db.saveDB();
  } catch (e) {
    logbuf.galat('jadwal', 'Gagal menyiapkan tabel: ' + e.message);
  }
}

// ── CRUD ─────────────────────────────────────────────────────────────
function daftar() {
  const out = [];
  try {
    const rs = db.getDB().exec('SELECT * FROM live_jadwal ORDER BY mulai ASC');
    if (!rs.length) return out;
    const kol = rs[0].columns;
    for (const row of rs[0].values) {
      const o = {};
      kol.forEach((k, i) => { o[k] = row[i]; });
      out.push(bentuk(o));
    }
  } catch (_) {}
  return out;
}

function bentuk(o) {
  const mulaiDate = dariWIB(o.mulai);
  const durasi = Number(o.durasi_menit) || 0;
  return {
    id: o.id,
    channelId: o.channel_id,
    channel_id: o.channel_id,
    judul: o.judul || '',
    deskripsi: o.deskripsi || '',
    tags: o.tags ? String(o.tags).split(',').filter(Boolean) : [],
    kategoriId: o.kategori_id || '10',
    kategori_id: o.kategori_id || '10',
    privasi: o.privasi || 'unlisted',
    orientasi: o.orientasi || 'horizontal',
    sumber: o.sumber || '',
    berkas: o.berkas || '',
    mulai: o.mulai || '',
    durasiMenit: durasi,
    durasi_menit: durasi,
    // POIN 4 — rentang durasi (random end live). 0 = tidak dipakai.
    durasiMin: Number(o.durasi_min) || 0,
    durasiMax: Number(o.durasi_max) || 0,
    ulangHarian: !!Number(o.ulang_harian),
    ulang_harian: !!Number(o.ulang_harian),
    loop: !!Number(o.loop),
    aktif: !!Number(o.aktif),
    siaranId: o.siaran_id || '',
    terakhir: o.terakhir || '',
    hasil: o.hasil || '',
    // POIN 2 — sampul tersimpan sebagai JSON di DB, dikembalikan sebagai objek
    thumbnail: (() => { try { return o.thumbnail ? JSON.parse(o.thumbnail) : null; } catch (_) { return null; } })(),
    jam: o.jam || (o.mulai || '').slice(11, 16) || '',
    autoSubtitle: !!Number(o.auto_subtitle),
    perpanjangPenonton: !!Number(o.perpanjang_penonton),
    acakHarian: !!Number(o.acak_harian),
    subtitleJudul: o.subtitle_judul || '',
    subtitleDeskripsi: o.subtitle_deskripsi || '',
    verticalStyle: o.vertical_style || 'blur',
    youtubeEvent: (() => { try { return o.youtube_event ? JSON.parse(o.youtube_event) : null; } catch (_) { return null; } })(),
    streamKey: o.stream_key || '',
    madeWithAI: !!Number(o.made_with_ai),
    mulaiMs: mulaiDate ? mulaiDate.getTime() : 0,
    selesaiMs: mulaiDate ? mulaiDate.getTime() + durasi * 60000 : 0,
    videoNama: o.video_nama || path.basename(o.berkas || '') || '',
    gambarNama: o.gambar_nama || (() => {
      try {
        const th = o.thumbnail ? (typeof o.thumbnail === 'string' ? JSON.parse(o.thumbnail) : o.thumbnail) : null;
        return path.basename((th && (th.berkas || th.file || '')) || '') || '';
      } catch (_) { return ''; }
    })(),
    sedangJalan: !!(o.siaran_id && live && modulLive().siaran.has(o.siaran_id))
  };
}

function cari(id) {
  return daftar().find(j => j.id === id) || null;
}

function tambah(data = {}) {
  const id = 'J' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const mulai = String(data.mulai || '').trim() || stempelWIB();
  if (!dariWIB(mulai)) throw new Error('Waktu mulai tidak sah — pakai format YYYY-MM-DDTHH:MM (jam WIB)');
  if (!data.channelId) throw new Error('Channel wajib dipilih');
  const sumber = String(data.sumber || '').trim();
  const berkas = String(data.berkas || '').trim();
  if (!sumber && !berkas) throw new Error('Sumber video wajib diisi (berkas PC atau tautan Google Drive)');
  const durasi = Math.max(1, Math.min(1440, Number(data.durasiMenit) || 120));
  // POIN 4 — rentang acak (min s/d maks) untuk jadwal harian.
  const durMin = Math.max(0, Math.min(1440, Number(data.durasiMin) || 0));
  const durMax = Math.max(0, Math.min(1440, Number(data.durasiMax) || 0));

  db.getDB().run(
    `INSERT INTO live_jadwal
      (id, channel_id, judul, deskripsi, tags, kategori_id, privasi, orientasi,
       sumber, berkas, mulai, durasi_menit, durasi_min, durasi_max, ulang_harian, loop, aktif, thumbnail,
       jam, auto_subtitle, perpanjang_penonton, acak_harian, subtitle_judul, subtitle_deskripsi, vertical_style, stream_key,
       video_nama, gambar_nama)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, String(data.channelId), String(data.judul || ''), String(data.deskripsi || ''),
     Array.isArray(data.tags) ? data.tags.join(',') : String(data.tags || ''),
     String(data.kategoriId || '10'), String(data.privasi || 'unlisted'),
     String(data.orientasi || 'horizontal'), sumber, berkas, mulai, durasi, durMin, durMax,
     data.ulangHarian ? 1 : 0, data.loop === false ? 0 : 1,
     data.thumbnail && data.thumbnail.mode ? JSON.stringify(data.thumbnail) : '',
     String(data.jam || mulai.slice(11, 16) || ''),
     data.autoSubtitle ? 1 : 0,
     data.perpanjangPenonton ? 1 : 0,
     data.acakHarian ? 1 : 0,
     String(data.subtitleJudul || ''),
     String(data.subtitleDeskripsi || ''),
     String(data.verticalStyle || 'blur'),
     String(data.streamKey || ''),
     String(data.videoNama || ''),
     String(data.gambarNama || '')]
  );
  db.saveDB();
  logbuf.info('jadwal', `Jadwal dibuat: ${id} mulai ${mulai} WIB selama ${durasi} menit`);
  return cari(id);
}

function ubah(id, data = {}) {
  const lama = cari(id);
  if (!lama) throw new Error('Jadwal tidak ditemukan: ' + id);
  const mulai = data.mulai != null ? String(data.mulai).trim() : lama.mulai;
  if (!dariWIB(mulai)) throw new Error('Waktu mulai tidak sah');
  db.getDB().run(
    `UPDATE live_jadwal SET channel_id=?, judul=?, deskripsi=?, tags=?, kategori_id=?,
       privasi=?, orientasi=?, sumber=?, berkas=?, mulai=?, durasi_menit=?,
       durasi_min=?, durasi_max=?,
       ulang_harian=?, loop=?, aktif=?, thumbnail=?,
       jam=?, auto_subtitle=?, perpanjang_penonton=?, subtitle_judul=?, subtitle_deskripsi=?, vertical_style=?, made_with_ai=? WHERE id=?`,
    [String(data.channelId || lama.channelId), String(data.judul != null ? data.judul : lama.judul),
     String(data.deskripsi != null ? data.deskripsi : lama.deskripsi),
     Array.isArray(data.tags) ? data.tags.join(',') : (data.tags != null ? String(data.tags) : lama.tags.join(',')),
     String(data.kategoriId || lama.kategoriId), String(data.privasi || lama.privasi),
     String(data.orientasi || lama.orientasi),
     String(data.sumber != null ? data.sumber : lama.sumber),
     String(data.berkas != null ? data.berkas : lama.berkas),
     mulai, Math.max(1, Math.min(1440, Number(data.durasiMenit) || lama.durasiMenit)),
     Math.max(0, Math.min(1440, data.durasiMin != null ? Number(data.durasiMin) : lama.durasiMin || 0)),
     Math.max(0, Math.min(1440, data.durasiMax != null ? Number(data.durasiMax) : lama.durasiMax || 0)),
     (data.ulangHarian != null ? !!data.ulangHarian : lama.ulangHarian) ? 1 : 0,
     (data.loop != null ? !!data.loop : lama.loop) ? 1 : 0,
     (data.aktif != null ? !!data.aktif : lama.aktif) ? 1 : 0,
     // POIN 2 — sampul: data.thumbnail bila dikirim, kalau tidak pakai yang lama
     (data.thumbnail != null
        ? (data.thumbnail && data.thumbnail.mode ? JSON.stringify(data.thumbnail) : '')
        : (lama.thumbnail ? JSON.stringify(lama.thumbnail) : '')),
     String(data.jam != null ? data.jam : (lama.jam || mulai.slice(11, 16) || '')),
     (data.autoSubtitle != null ? !!data.autoSubtitle : !!lama.autoSubtitle) ? 1 : 0,
     (data.perpanjangPenonton != null ? !!data.perpanjangPenonton : !!lama.perpanjangPenonton) ? 1 : 0,
     String(data.subtitleJudul != null ? data.subtitleJudul : (lama.subtitleJudul || '')),
     String(data.subtitleDeskripsi != null ? data.subtitleDeskripsi : (lama.subtitleDeskripsi || '')),
     String(data.verticalStyle != null ? data.verticalStyle : (lama.verticalStyle || 'blur')),
     (data.madeWithAI != null ? !!data.madeWithAI : !!lama.madeWithAI) ? 1 : 0,
     id]
  );
  db.saveDB();
  return cari(id);
}

function ubahSetelan(id, data = {}) {
  const lama = cari(id);
  if (!lama) throw new Error('Jadwal tidak ditemukan: ' + id);
  // Hanya menimpa SETELAN. Jam, tanggal mulai, channel, status, dan hasil
  // jadwal sumber sengaja dipertahankan agar Copy to all tidak mengubah jam.
  db.getDB().run(
    `UPDATE live_jadwal SET judul=?, deskripsi=?, tags=?, kategori_id=?, privasi=?, orientasi=?,
       sumber=?, berkas=?, durasi_menit=?, durasi_min=?, durasi_max=?, loop=?, thumbnail=?,
       auto_subtitle=?, perpanjang_penonton=?, subtitle_judul=?, subtitle_deskripsi=?, vertical_style=? WHERE id=?`,
    [String(data.judul != null ? data.judul : lama.judul || ''),
     String(data.deskripsi != null ? data.deskripsi : lama.deskripsi || ''),
     Array.isArray(data.tags) ? data.tags.join(',') : String(data.tags != null ? data.tags : (lama.tags || []).join(',')),
     String(data.kategoriId != null ? data.kategoriId : lama.kategoriId || '10'),
     String(data.privasi != null ? data.privasi : lama.privasi || 'unlisted'),
     String(data.orientasi != null ? data.orientasi : lama.orientasi || 'horizontal'),
     String(data.sumber != null ? data.sumber : lama.sumber || ''),
     String(data.berkas != null ? data.berkas : lama.berkas || ''),
     Math.max(1, Math.min(1440, Number(data.durasiMenit != null ? data.durasiMenit : lama.durasiMenit) || 120)),
     Math.max(0, Math.min(1440, Number(data.durasiMin != null ? data.durasiMin : lama.durasiMin) || 0)),
     Math.max(0, Math.min(1440, Number(data.durasiMax != null ? data.durasiMax : lama.durasiMax) || 0)),
     data.loop != null ? (data.loop ? 1 : 0) : (lama.loop ? 1 : 0),
     data.thumbnail != null ? (data.thumbnail && data.thumbnail.mode ? JSON.stringify(data.thumbnail) : '') : (lama.thumbnail ? JSON.stringify(lama.thumbnail) : ''),
     data.autoSubtitle != null ? (data.autoSubtitle ? 1 : 0) : (lama.autoSubtitle ? 1 : 0),
     data.perpanjangPenonton != null ? (data.perpanjangPenonton ? 1 : 0) : (lama.perpanjangPenonton ? 1 : 0),
     String(data.subtitleJudul != null ? data.subtitleJudul : lama.subtitleJudul || ''),
     String(data.subtitleDeskripsi != null ? data.subtitleDeskripsi : lama.subtitleDeskripsi || ''),
     String(data.verticalStyle != null ? data.verticalStyle : lama.verticalStyle || 'blur'),
     id]
  );
  db.saveDB();
  return cari(id);
}

function hapus(id) {
  db.getDB().run('DELETE FROM live_jadwal WHERE id=?', [id]);
  db.saveDB();
  logbuf.info('jadwal', 'Jadwal dihapus: ' + id);
  return true;
}

function setAktif(id, aktif) {
  db.getDB().run('UPDATE live_jadwal SET aktif=? WHERE id=?', [aktif ? 1 : 0, id]);
  db.saveDB();
  return cari(id);
}

function tandai(id, { siaranId, hasil, mulaiBaru, videoNama, gambarNama } = {}) {
  try {
    const sets = [];
    const vals = [];
    if (siaranId !== undefined) { sets.push('siaran_id=?'); vals.push(siaranId || ''); }
    if (hasil !== undefined) { sets.push('hasil=?'); vals.push(hasil || ''); }
    sets.push('terakhir=?'); vals.push(stempelWIB());
    if (mulaiBaru) { sets.push('mulai=?'); vals.push(mulaiBaru); }
    if (videoNama) { sets.push('video_nama=?'); vals.push(String(videoNama)); }
    if (gambarNama) { sets.push('gambar_nama=?'); vals.push(String(gambarNama)); }
    if (sets.length) {
      vals.push(id);
      db.getDB().run(`UPDATE live_jadwal SET ${sets.join(', ')} WHERE id=?`, vals);
      db.saveDB();
    }
  } catch (_) {}
}

/** Naikkan waktu mulai satu hari (untuk jadwal ulang harian). */

/** Ambil setelan permanen channel (live_channel_settings) dan terapkan ke satu jadwal.
 * Dipakai saat ganti hari supaya setelan form tidak hilang / tetap dipakai untuk hari berikutnya.
 */
function terapkanSettingsChannelKeJadwal(jadwalId) {
  try {
    const j = cari(jadwalId);
    if (!j || !j.channelId) return;
    const rs = db.getDB().exec('SELECT settings_json FROM live_channel_settings WHERE channel_id = ? LIMIT 1', [String(j.channelId)]);
    if (!rs.length || !rs[0].values.length) return;
    let st = {};
    try { st = JSON.parse(String(rs[0].values[0][0] || '{}')) || {}; } catch (_) { return; }
    if (!st || typeof st !== 'object' || !Object.keys(st).length) return;

    const data = {
      judul: st.judul,
      deskripsi: st.deskripsi,
      tags: st.tags,
      kategoriId: st.kategoriId,
      privasi: st.privasi,
      orientasi: st.orientasi,
      sumber: st.sumber,
      berkas: st.berkas,
      durasiMin: st.durasiMin,
      durasiMax: st.durasiMax,
      loop: st.loop,
      thumbnail: st.thumbnail,
      autoSubtitle: st.autoSubtitle,
      perpanjangPenonton: st.perpanjangPenonton,
      subtitleJudul: st.subtitleJudul,
      subtitleDeskripsi: st.subtitleDeskripsi,
      verticalStyle: st.verticalStyle,
      madeWithAI: st.madeWithAI
    };
    // Hanya timpa field yang ada di setelan channel
    const clean = {};
    for (const [k, v] of Object.entries(data)) {
      if (v !== undefined && v !== null) clean[k] = v;
    }
    if (Object.keys(clean).length) ubahSetelan(jadwalId, clean);
  } catch (e) {
    logbuf.galat('jadwal', 'gagal terapkan settings channel: ' + e.message);
  }
}


function setYoutubeEvent(id, event) {
  const lama = cari(id);
  if (!lama) return null;
  db.getDB().run('UPDATE live_jadwal SET youtube_event=? WHERE id=?', [event ? JSON.stringify(event) : '', id]);
  db.saveDB();
  return cari(id);
}

function tambahHari(mulai, hari = 1) {
  const d = dariWIB(mulai);
  if (!d) return mulai;
  d.setUTCDate(d.getUTCDate() + hari);
  return stempelWIB(d);
}

// ── Penjadwal ────────────────────────────────────────────────────────
/**
 * Satu putaran pemeriksaan. Aman dipanggil sesering apa pun — dipakai
 * penjadwal berkala DAN dipanggil manual oleh uji.
 */

/** Hitung durasi siaran (acak) supaya event tetap saling nyambung.
 *  - Minimal = durasiMin (misal 20 menit)
 *  - Maksimal = durasiMax (boleh longgar, misal 50, 100, atau lebih)
 *  - Kalau max tidak diisi / 0 → anggap longgar (sampai 180 menit)
 *  - Event berikutnya tetap mulai 10 menit sebelum event ini berakhir
 *    (overlap), jadi tetap nyambung meski durasinya acak.
 */
function durasiPasBerikutnya(j, semua) {
  const berikutnya = semua
    .filter(x => x.channelId === j.channelId && x.id !== j.id && x.mulaiMs > (j.mulaiMs || 0))
    .sort((a, b) => a.mulaiMs - b.mulaiMs)[0];

  let min = Number(j.durasiMin) || 0;
  let max = Number(j.durasiMax) || 0;
  const tetap = Number(j.durasiMenit) || 0;

  // PATUHI SETELAN USER (sama seperti live.js hitungDurasi):
  //  • hanya min diisi → durasi TETAP = min (dulu max dilonggarkan jadi 180 menit sehingga
  //    live bisa hidup jauh melewati slot berikutnya dan jumlah live serentak membengkak)
  //  • hanya max diisi → durasi TETAP = max
  if (min > 0 && (!max || max < min)) max = min;
  if (!min && max > 0) min = max;
  if (!min && tetap > 0) { min = tetap; max = tetap; }
  // Tidak ada setelan durasi sama sekali → default lama (20–180 menit)
  if (!min) { min = 20; max = 180; }
  if (!max || max < min) max = min;

  // Acak antara min dan max
  let durasi = min + Math.floor(Math.random() * (max - min + 1));

  // Kalau ada event berikutnya dan gap-nya pendek,
  // jangan biarkan durasi terlalu pendek dari gap (supaya tetap ada ruang overlap)
  if (berikutnya && j.mulaiMs) {
    const gapMenit = Math.round((berikutnya.mulaiMs - j.mulaiMs) / 60000);
    if (gapMenit > 0 && durasi < Math.min(gapMenit, min)) {
      durasi = Math.min(gapMenit, min);
    }
  }

  const nextUrl = (berikutnya && berikutnya.youtubeEvent && berikutnya.youtubeEvent.watchUrl) || '';
  return { durasi, berikutnya, nextUrl };
}

// ── Pre-assign nama file acak dari GDrive supaya tampil di kartu ──────
async function isiNamaFileAcak(jadwalId) {
  try {
    const j = cari(jadwalId);
    if (!j) return;
    const gdrive = require('./gdrive');
    let videoNama = j.videoNama || '';
    let gambarNama = j.gambarNama || '';

    // Video dari folder GDrive
    if (!videoNama && j.sumber && /\/folders\//i.test(j.sumber)) {
      try {
        const pilih = await gdrive.ambilBerikutnyaDariFolder(j.sumber, 'video');
        if (pilih && pilih.nama) videoNama = pilih.nama;
      } catch (_) {}
    }
    // Gambar dari folder GDrive
    if (!gambarNama && j.thumbnail && j.thumbnail.tautan && /\/folders\//i.test(j.thumbnail.tautan)) {
      try {
        const pilih = await gdrive.ambilBerikutnyaDariFolder(j.thumbnail.tautan, 'gambar');
        if (pilih && pilih.nama) gambarNama = pilih.nama;
      } catch (_) {}
    }
    if (videoNama || gambarNama) {
      tandai(jadwalId, { videoNama: videoNama || undefined, gambarNama: gambarNama || undefined });
    }
  } catch (_) {}
}

// ── Acak jumlah & jam harian (Opsi 4) ──────────────────────────────────
// Setiap hari, untuk channel yang punya jadwal acakHarian:
// - Pilih secara acak berapa event yang aktif (minEvent–maxEvent)
// - Untuk yang terpilih, acak menit dalam jam dasar (atau ± acakMenit)
// - Yang tidak terpilih di-skip hari ini (mulai digeser ke besok)
let terakhirAcakHari = '';

// Tanggal pengacakan terakhir disimpan di DB. Tanpa ini, restart server di siang hari
// mengacak ULANG rencana hari itu (slot bisa dibuang/digeser), padahal jadwal sudah disetting.
function bacaAcakTerakhir() {
  try {
    const rs = db.getDB().exec("SELECT value FROM settings WHERE key = 'jadwal_acak_terakhir' LIMIT 1");
    if (rs.length && rs[0].values.length) return String(rs[0].values[0][0] || '');
  } catch (_) {}
  return '';
}
function simpanAcakTerakhir(hari) {
  try {
    db.getDB().run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", ['jadwal_acak_terakhir', hari]);
    db.saveDB();
  } catch (_) {}
}

function acakJadwalHarianSekali() {
  const hariIni = stempelWIB().slice(0, 10);
  if (terakhirAcakHari === hariIni) return;
  if (!terakhirAcakHari) terakhirAcakHari = bacaAcakTerakhir();
  if (terakhirAcakHari === hariIni) return;
  terakhirAcakHari = hariIni;
  simpanAcakTerakhir(hariIni);

  try {
    const semua = daftar().filter(j => j.acakHarian && j.ulangHarian && j.aktif);
    const perChannel = {};
    for (const j of semua) {
      const cid = j.channelId;
      if (!perChannel[cid]) perChannel[cid] = [];
      perChannel[cid].push(j);
    }

    for (const [cid, daftarJ] of Object.entries(perChannel)) {
      let minE = 1, maxE = daftarJ.length, acakMenit = 0, geser = 5;
      try {
        const rs = db.getDB().exec('SELECT settings_json FROM live_channel_settings WHERE channel_id = ? LIMIT 1', [cid]);
        if (rs.length && rs[0].values.length) {
          const st = JSON.parse(rs[0].values[0][0] || '{}') || {};
          minE = Number(st.minEvent) || 1;
          maxE = Number(st.maxEvent) || daftarJ.length;
          acakMenit = Number(st.acakMenit) || 0;
          geser = Number(st.geser) || 5;
          var acakDurasiUnik = !!st.acakDurasiUnik;
          var minDurAcak = Number(st.minDurAcak) || 5;
          var maxDurAcak = Number(st.maxDurAcak) || 30;
        }
      } catch (_) {}
      minE = Math.max(1, Math.min(daftarJ.length, minE));
      maxE = Math.max(minE, Math.min(daftarJ.length, maxE));
      geser = Math.max(1, Math.min(60, geser));

      // Acak jumlah
      const jumlah = minE + Math.floor(Math.random() * (maxE - minE + 1));
      // Acak urutan
      const shuffled = [...daftarJ];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const k = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[k]] = [shuffled[k], shuffled[i]];
      }
      const terpilih = shuffled.slice(0, jumlah);
      const diSkip = shuffled.slice(jumlah);

      // Hitung waktu awal dulu
      const waktuList = [];
      for (const j of terpilih) {
        const baseJam = (j.jam || '00:00').slice(0, 5);
        const [hh, mm] = baseJam.split(':').map(Number);
        let menitBaru = mm;
        // Acak menit tiap hari supaya tidak monoton (meski pakai jumlah per jam + geser)
        if (acakMenit > 0) {
          const delta = Math.floor(Math.random() * (acakMenit * 2 + 1)) - acakMenit;
          menitBaru = Math.max(0, Math.min(59, mm + delta));
        }
        // Setelah diacak, geser akan diterapkan di bawah supaya tidak tabrakan
        const totalMenit = hh * 60 + menitBaru;
        waktuList.push({ j, totalMenit, hh, mm: menitBaru });
      }
      // Sort by time
      waktuList.sort((a, b) => a.totalMenit - b.totalMenit);
      // Apply geser: ensure minimum interval
      for (let i = 1; i < waktuList.length; i++) {
        const prev = waktuList[i - 1].totalMenit;
        if (waktuList[i].totalMenit < prev + geser) {
          waktuList[i].totalMenit = prev + geser;
        }
      }
      // Save the adjusted times + unique durations if Opsi 5
      let durasiUnikHariIni = [];
      if (typeof acakDurasiUnik !== 'undefined' && acakDurasiUnik && waktuList.length) {
        const possible = [];
        for (let d = minDurAcak; d <= maxDurAcak; d++) possible.push(d);
        for (let i = possible.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [possible[i], possible[j]] = [possible[j], possible[i]];
        }
        while (durasiUnikHariIni.length < waktuList.length) {
          durasiUnikHariIni = durasiUnikHariIni.concat(possible.slice());
        }
        durasiUnikHariIni = durasiUnikHariIni.slice(0, waktuList.length);
      }
      for (let idx = 0; idx < waktuList.length; idx++) {
        const item = waktuList[idx];
        const hh = Math.floor(item.totalMenit / 60) % 24;
        const mm = item.totalMenit % 60;
        const jamBaru = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
        const mulaiBaru = hariIni + 'T' + jamBaru;
        const durasiBaru = (durasiUnikHariIni.length > idx) ? durasiUnikHariIni[idx] : null;
        try {
          if (durasiBaru != null) {
            db.getDB().run('UPDATE live_jadwal SET mulai=?, jam=?, durasi_menit=? WHERE id=?', [mulaiBaru, jamBaru, durasiBaru, item.j.id]);
          } else {
            db.getDB().run('UPDATE live_jadwal SET mulai=?, jam=? WHERE id=?', [mulaiBaru, jamBaru, item.j.id]);
          }
        } catch (_) {}
      }
      for (const j of diSkip) {
        // Geser ke besok supaya tidak jalan hari ini
        const besok = tambahHari(j.mulai || (hariIni + 'T' + (j.jam || '00:00')));
        try {
          db.getDB().run('UPDATE live_jadwal SET mulai=? WHERE id=?', [besok, j.id]);
        } catch (_) {}
      }
      db.saveDB();
      logbuf.info('jadwal', `Acak harian channel ${cid}: ${jumlah}/${daftarJ.length} event aktif hari ini`);
    }
  } catch (e) {
    logbuf.galat('jadwal', 'Gagal acak harian: ' + e.message);
  }
}

// ── LIVE ABADI (Opsi 4) ────────────────────────────────────────────────
// Kalau kotak "Live abadi" dicentang di setelan channel, ada SATU livestream
// yang online terus selama server hidup, berjalan paralel dengan jadwal acak.
// Penjaga ini dipanggil tiap putaran penjadwal (hanya saat START aktif):
//   • belum ada live abadi di channel → buat (pakai setelan channel yang tersimpan)
//   • live abadi mati/putus            → buat lagi, dengan jeda + backoff bila gagal terus
//   • kotak dicabut / channel tidak dipilih / scheduler STOP → hentikan
// Live abadi tidak dihitung ke batas jumlah live per channel.
const liveAbadiState = new Map();   // channelId -> { sedangMulai, cobaLagiMs, gagal, mulaiMs }
let liveAbadiTerakhirCek = 0;

function channelLiveAbadi() {
  const hasil = [];
  try {
    const rs = db.getDB().exec(
      'SELECT s.channel_id, s.settings_json FROM live_channel_settings s JOIN channels c ON c.id = s.channel_id');
    if (!rs.length) return hasil;
    for (const [cid, js] of rs[0].values) {
      try {
        const st = JSON.parse(js || '{}') || {};
        if (st.liveAbadi === true) hasil.push({ channelId: String(cid), st });
      } catch (_) {}
    }
  } catch (_) {}
  return hasil;
}

function liveAbadiAktif(channelId) {
  try {
    return modulLive().daftarLive({ aktif: true })
      .filter(s => s.abadi && (!channelId || String(s.channelId) === String(channelId)));
  } catch (_) { return []; }
}

function hentikanLiveAbadiId(id, alasan) {
  try { modulLive().hentikanLive(id, { alasan }); logbuf.info('jadwal', `Live abadi ${id} dihentikan: ${alasan}`); } catch (_) {}
}

function hentikanSemuaLiveAbadi(alasan) {
  for (const s of liveAbadiAktif()) hentikanLiveAbadiId(s.id, alasan);
  liveAbadiState.clear();
}

/**
 * Link Google Drive bila tab sumber channel = Google Drive, selain itu ''.
 * Kolom "berkas" lokal bisa masih menyimpan path lama walau user sudah pindah ke Drive,
 * jadi tab yang dipilih harus menang.
 */
function linkDriveSetelan(st, cadangan) {
  if (!st || st.sumberMode !== 'gdrive') return '';
  return String(cadangan || st.sumber || '').trim();
}

function setelanChannel(channelId) {
  try {
    const rs = db.getDB().exec('SELECT settings_json FROM live_channel_settings WHERE channel_id = ? LIMIT 1', [String(channelId)]);
    if (rs.length && rs[0].values.length) return JSON.parse(rs[0].values[0][0] || '{}') || {};
  } catch (_) {}
  return {};
}

// ── THUMBNAIL JADWAL: selalu ikut setelan channel TERBARU saat live ─────
// Baris jadwal menyimpan salinan thumbnail saat dibuat; kalau setelan channel
// diganti sesudahnya, salinan itu basi. Setelan channel (bila ada kuncinya) menang;
// kosong/null di setelan = tanpa thumbnail.
function thumbSetelan(channelId, cadangan) {
  const st = setelanChannel(channelId);
  if (Object.prototype.hasOwnProperty.call(st, 'thumbnail')) {
    return (st.thumbnail && st.thumbnail.mode) ? st.thumbnail : null;
  }
  return (cadangan && cadangan.mode) ? cadangan : null;
}
function tandaThumb(c) {
  return (c && c.mode) ? JSON.stringify([c.mode, c.berkas || '', c.folder || '', c.tautan || '']) : '';
}
/** Info thumbnail yang ditempel ke youtubeEvent supaya saat mulai TIDAK perlu pasang ulang (hemat 50 unit). */
function infoThumbEvent(cfg, br) {
  const t = br && br.thumbnail;
  if (!cfg || !cfg.mode || !t) return {};
  return {
    thumbTanda: tandaThumb(cfg),
    thumb: { terpasang: !!t.terpasang, nama: t.nama || '', jalurTerpilih: t.jalurTerpilih || '' }
  };
}
/** Thumbnail yang dipakai saat jadwal mulai. sudahPasang=true → gambar event YouTube sudah benar, jangan set ulang. */
function thumbUntukMulai(j) {
  const asli = thumbSetelan(j.channelId, j.thumbnail);
  const ev = j.youtubeEvent;
  if (asli && ev && ev.thumb && ev.thumb.terpasang && ev.thumb.jalurTerpilih &&
      ev.thumbTanda === tandaThumb(asli) && fs.existsSync(ev.thumb.jalurTerpilih)) {
    return { asli, thumb: { mode: 'single', berkas: ev.thumb.jalurTerpilih, acakVideo: false }, sudahPasang: true };
  }
  return { asli, thumb: asli, sudahPasang: false };
}
function adaFolderAcak(c) { return !!(c && (c.folder || c.acakVideo)); }

/**
 * Rencana thumbnail satu jadwal untuk ditampilkan di panel (tanpa memanggil YouTube).
 * Mengembalikan { jalur, nama, label, status } — jalur '' bila belum bisa ditebak.
 */
function rencanaThumb(j) {
  const cfg = thumbSetelan(j.channelId, j.thumbnail);
  if (!cfg) return { jalur: '', nama: '', label: 'tanpa thumbnail', status: 'kosong' };
  const ev = j.youtubeEvent;
  if (ev && ev.thumb && ev.thumb.terpasang && ev.thumb.jalurTerpilih &&
      ev.thumbTanda === tandaThumb(cfg) && fs.existsSync(ev.thumb.jalurTerpilih)) {
    return { jalur: ev.thumb.jalurTerpilih, nama: path.basename(ev.thumb.jalurTerpilih), label: 'sudah terpasang di event YouTube', status: 'terpasang' };
  }
  const mode = cfg.mode === 'unggah' ? 'single' : cfg.mode;
  if (mode === 'single' && cfg.berkas && !adaFolderAcak(cfg) ) {
    const p = path.resolve(String(cfg.berkas));
    if (fs.existsSync(p)) return { jalur: p, nama: path.basename(p), label: 'sesuai setelan channel', status: 'setelan' };
    return { jalur: '', nama: path.basename(p), label: 'berkas tidak ditemukan di server', status: 'hilang' };
  }
  if (mode === 'gdrive-file' && cfg.tautan) {
    try {
      const id = require('./gdrive').idGDrive(cfg.tautan);
      const dir = require('./thumb').folderThumb();
      const nama = id ? fs.readdirSync(dir).find(n => n.startsWith('gd-' + id)) : '';
      if (nama) return { jalur: path.join(dir, nama), nama, label: 'Google Drive (sesuai setelan)', status: 'setelan' };
    } catch (_) {}
    return { jalur: '', nama: '', label: 'Google Drive — diunduh saat dipasang', status: 'acak' };
  }
  if (adaFolderAcak(cfg) || mode === 'folder') {
    let n = 0;
    try { n = daftarAsetFolder(cfg.folder || folderAsetChannel(j.channelId)).gambar.length; } catch (_) {}
    return { jalur: '', nama: '', label: `dipilih acak saat live (${n} gambar di folder)`, status: 'acak' };
  }
  if (mode === 'gdrive-folder') return { jalur: '', nama: '', label: 'urut dari folder Google Drive saat live', status: 'acak' };
  return { jalur: '', nama: '', label: 'mode ' + mode, status: 'acak' };
}

/**
 * Pilihan video/thumbnail khusus live abadi (opsional, dari setelan channel).
 *   abadiVideo: { mode: 'ikut' | 'berkas' | 'gdrive', berkas, tautan }
 *   abadiThumb: { mode: 'ikut' | 'tanpa' | 'single' | 'gdrive-file', berkas, tautan }
 *   abadiJudul / abadiDeskripsi: teks (boleh spintax). Kosong = ikuti judul/deskripsi channel.
 * 'ikut' (atau kosong) = perilaku lama: ikuti setelan channel.
 */
function pilihanAbadi(st) {
  const v = (st && st.abadiVideo) || {}, t = (st && st.abadiThumb) || {};
  let video = null, thumb = null;
  if (v.mode === 'berkas' && String(v.berkas || '').trim()) video = { berkas: String(v.berkas).trim(), sumber: '' };
  else if (v.mode === 'gdrive' && String(v.tautan || '').trim()) video = { berkas: '', sumber: String(v.tautan).trim() };
  if (t.mode === 'tanpa') thumb = { mode: '' };
  else if (t.mode === 'single' && String(t.berkas || '').trim()) thumb = { mode: 'single', berkas: String(t.berkas).trim() };
  else if (t.mode === 'gdrive-file' && String(t.tautan || '').trim()) thumb = { mode: 'gdrive-file', tautan: String(t.tautan).trim() };
  const judul = String((st && st.abadiJudul) || '').trim();
  const deskripsi = String((st && st.abadiDeskripsi) || '').trim();
  return { video, thumb, judul, deskripsi, tanda: JSON.stringify([video, thumb, judul, deskripsi]) };
}

async function mulaiLiveAbadi(channelId, st, state) {
  const lv = modulLive();
  let berkas = String(st.berkas || '').trim();
  let sumber = String(st.sumber || '').trim();
  let thumb = (st.thumbnail && st.thumbnail.mode) ? st.thumbnail : null;
  const pilih = pilihanAbadi(st);
  // Pilih video/gambar seperti jadwal biasa: mode folder → acak; kalau tidak ada
  // sumber sama sekali, pakai folder aset channel.
  let folder = (thumb && (thumb.folder || thumb.acakVideo)) ? (thumb.folder || folderAsetChannel(channelId)) : '';
  const drive = linkDriveSetelan(st);
  if (drive) { berkas = ''; sumber = drive; }
  // Video pilihan khusus live abadi menang atas setelan channel.
  if (pilih.video) { berkas = pilih.video.berkas; sumber = pilih.video.sumber; }
  if (pilih.thumb) thumb = pilih.thumb.mode ? pilih.thumb : null;
  if (!folder && !berkas && !sumber) { try { folder = folderAsetChannel(channelId); } catch (_) {} }
  // Folder acak hanya dipakai untuk bagian yang BELUM dipilih khusus.
  if (folder && !(pilih.video && pilih.thumb)) {
    const aset = pilihAcakAset(folder);
    if (!pilih.video && aset.video && !drive) { berkas = aset.video; sumber = ''; }
    if (!pilih.thumb) thumb = thumbAcak(aset.folder, aset.gambar);
  }
  state.tanda = pilih.tanda;
  // Judul/deskripsi khusus live abadi menang atas setelan channel (kosong = ikut channel).
  // Terjemahan otomatis ikut teks yang dipakai: kolom terjemahan channel dikosongkan
  // untuk bagian yang diganti, supaya terjemahan dibuat dari judul/deskripsi abadi.
  const judulPakai = pilih.judul || st.judul || 'Siaran 24 jam';
  const deskripsiPakai = pilih.deskripsi || st.deskripsi || '';
  const rekam = await lv.mulaiLive({
    channelId,
    judul: judulPakai,
    deskripsi: deskripsiPakai,
    tags: st.tags,
    kategoriId: st.kategoriId,
    privasi: st.privasi,
    orientasi: st.orientasi,
    sumber, berkas,
    loop: true,                       // video diulang tanpa henti
    durasiMin: 0, durasiMax: 0, durasiMenit: 0,   // 0 = tanpa batas, tidak ada stop otomatis
    thumbnail: thumb,
    autoSubtitle: !!st.autoSubtitle,
    perpanjangPenonton: false,
    subtitleJudul: pilih.judul ? '' : (st.subtitleJudul || ''),
    subtitleDeskripsi: pilih.deskripsi ? '' : (st.subtitleDeskripsi || ''),
    verticalStyle: st.verticalStyle || 'blur',
    madeWithAI: st.madeWithAI === true,
    autoMulai: true,
    autoStop: false,                  // putus sebentar jangan menutup siaran di YouTube
    maksPutus: 5,                     // gagal 5x beruntun → ganti broadcast baru
    abadi: true
  });
  state.mulaiMs = Date.now();
  logbuf.sukses('jadwal', `Live abadi channel ${channelId} dimulai — siaran ${rekam.id}`);
}

function jagaLiveAbadi(opsi = {}) {
  const sekarang = Date.now();
  if (!opsi.paksa && sekarang - liveAbadiTerakhirCek < 10000) return;
  liveAbadiTerakhirCek = sekarang;

  const diinginkan = new Set();
  for (const { channelId, st } of channelLiveAbadi()) {
    if (!channelDiizinkanScheduler(channelId)) continue;
    diinginkan.add(channelId);
    let state = liveAbadiState.get(channelId);
    if (!state) { state = { sedangMulai: false, cobaLagiMs: 0, gagal: 0, mulaiMs: 0 }; liveAbadiState.set(channelId, state); }
    if (state.sedangMulai) continue;
    const online = liveAbadiAktif(channelId);
    // Pilihan judul/deskripsi/video/thumbnail diubah saat live abadi jalan → hentikan, penjaga membuatnya lagi
    // dengan pilihan baru (tanpa jeda/backoff karena ini disengaja).
    const tandaBaru = pilihanAbadi(st).tanda;
    if (online.length && state.tanda !== undefined && state.tanda !== tandaBaru) {
      state.tanda = tandaBaru;
      state.mulaiMs = 0; state.gagal = 0; state.cobaLagiMs = 0;
      for (const s of online) hentikanLiveAbadiId(s.id, 'judul/deskripsi/video/thumbnail live abadi diganti');
      continue;
    }
    if (online.length) {   // sudah online → cek berkala (5 menit) apakah YouTube masih menganggapnya live
      if (sekarang - (state.cekYtMs || 0) >= 300000) {
        state.cekYtMs = sekarang;
        Promise.resolve(modulLive().periksaBroadcastAbadi(online[0].id)).catch(() => {});
      }
      continue;
    }

    // Live abadi tadi mati. Kalau umurnya sangat pendek, anggap gagal → jeda makin lama
    // supaya tidak membanjiri YouTube API dengan broadcast baru.
    if (state.mulaiMs) {
      state.gagal = (sekarang - state.mulaiMs < 120000) ? state.gagal + 1 : 0;
      state.cobaLagiMs = sekarang + (state.gagal ? Math.min(30000 * Math.pow(2, state.gagal - 1), 600000) : 5000);
      state.mulaiMs = 0;
      logbuf.ingat('jadwal', `Live abadi channel ${channelId} berhenti — dicoba lagi sekitar ${Math.round((state.cobaLagiMs - sekarang) / 1000)} detik`);
    }
    if (sekarang < state.cobaLagiMs) continue;

    state.sedangMulai = true;
    mulaiLiveAbadi(channelId, st, state)
      .catch(e => {
        state.gagal++;
        state.cobaLagiMs = Date.now() + Math.min(30000 * Math.pow(2, state.gagal - 1), 600000);
        logbuf.galat('jadwal', `Live abadi channel ${channelId} gagal dimulai: ${e.message} (coba lagi ${Math.round((state.cobaLagiMs - Date.now()) / 1000)} detik)`);
      })
      .finally(() => { state.sedangMulai = false; });
  }

  // Kotak dicabut / channel tidak dipilih di START → hentikan live abadi-nya.
  for (const s of liveAbadiAktif()) {
    if (!diinginkan.has(String(s.channelId))) hentikanLiveAbadiId(s.id, 'live abadi dimatikan');
  }
  for (const cid of [...liveAbadiState.keys()]) if (!diinginkan.has(cid)) liveAbadiState.delete(cid);
}

/** Dipanggil setelah setelan channel disimpan supaya centang/cabut langsung berlaku. */
function sinkronLiveAbadi() {
  if (!penjadwalAktif) return;
  jagaLiveAbadi({ paksa: true });
}


let periksaUlang = false;   // ada pemicu (timer tepat waktu) yang datang saat putaran lain masih jalan

async function periksaSekarang() {
  // Acak jumlah & jam harian sekali per hari (Opsi 4)
  try { acakJadwalHarianSekali(); } catch (_) {}

  // Live abadi (Opsi 4): dijaga terpisah dari jadwal, TIDAK menunggu batch event di bawah
  // dan tidak memblokir pemeriksaan jadwal.
  if (penjadwalAktif) {
    try { jagaLiveAbadi(); } catch (e) { logbuf.galat('jadwal', 'Penjaga live abadi galat: ' + e.message); }
  }

  // Coba buat batch event untuk hari berikutnya (sekali sehari, setelah jam 05:00)
  try { await buatEventBatchHariBerikutnya(); } catch (_) {}

  if (!penjadwalAktif) return { dimulai: [], dihentikan: [], dilewati: [], nonaktif: true };
  // Pengaman 1: dua putaran pemeriksaan TIDAK boleh tumpang-tindih.
  // Pemicu yang ditolak karena sibuk dicatat, lalu putaran diulang segera setelah selesai
  // supaya jam mulai/stop tidak telat sampai heartbeat berikutnya.
  if (sedangPeriksa) { periksaUlang = true; return { dimulai: [], dihentikan: [], dilewati: [], sibuk: true }; }
  sedangPeriksa = true;
  try {
    return await periksaDalam();
  } finally {
    sedangPeriksa = false;
    if (periksaUlang && penjadwalAktif) {
      periksaUlang = false;
      setTimeout(() => periksaSekarang().catch(() => {}), 250).unref?.();
    }
  }
}

/** Apakah channel ini sedang punya siaran yang masih berjalan? */
function cariSiaranChannel(channelId) {
  try {
    const lv = modulLive();
    return lv.daftarLive({ channelId, aktif: true });
  } catch (_) { return []; }
}

function channelDiizinkanScheduler(channelId) {
  if (schedulerChannelIds === null) return true;
  return schedulerChannelIds.has(String(channelId || ''));
}

function bersihkanTimerScheduler() {
  for (const t of timerJadwal.values()) clearTimeout(t);
  timerJadwal.clear();
}

async function periksaDalam() {
  const sekarang = Date.now();
  const hasil = { dimulai: [], dihentikan: [], dilewati: [] };
  const lv = modulLive();
  const BATAS_TERLAMBAT_MS = 10 * 60 * 1000; // recovery setelah restart sampai 10 menit

  for (const j of daftar()) {
    // Jadwal dimatikan / sudah tidak relevan: hapus timer presisi.
    if (!j.aktif) {
      const t = timerJadwal.get(j.id);
      if (t) { clearTimeout(t); timerJadwal.delete(j.id); }
      continue;
    }

    // 1) Siaran sedang berjalan? Durasi dihitung dari proses FFmpeg benar-benar mulai,
    // bukan dari jam jadwal. Ini mencegah live yang terlambat beberapa detik/menit
    // langsung dipotong karena waktu jadwal sudah lewat.
    if (j.siaranId) {
      const s = lv.siaran.get(j.siaranId);
      if (!s) {
        tandai(j.id, { siaranId: '', hasil: 'siaran tidak lagi aktif' });
        if (j.ulangHarian) {
          terapkanSettingsChannelKeJadwal(j.id);
          let baru = j.mulai;
          while (dariWIB(baru) && dariWIB(baru).getTime() <= sekarang) baru = tambahHari(baru);
          tandai(j.id, { siaranId: '', hasil: 'siaran hilang → jadwal berikutnya', mulaiBaru: baru });
          aturTimerJadwal(cari(j.id));
        } else {
          setAktif(j.id, false);
        }
        continue;
      }
      // 'terputus' = FFmpeg putus dan SEDANG menunggu sambung ulang otomatis (jeda 5–60 dtk).
      // Itu belum selesai: jangan hapus pelacakan siaran, nanti tersambung lagi dan
      // stop-nya tetap mengikuti waktu selesai absolut.
      const sedangSambungUlang = s.status === 'terputus' && s.autoUlang !== false &&
        (Number(s.putus) || 0) < (Number(s.maksPutus) || 5);
      if (STATUS_SELESAI.includes(s.status) && !sedangSambungUlang) {
        if (j.ulangHarian) {
          terapkanSettingsChannelKeJadwal(j.id);
          let baru = j.mulai;
          while (dariWIB(baru) && dariWIB(baru).getTime() <= sekarang) baru = tambahHari(baru);
          tandai(j.id, { siaranId: '', hasil: 'selesai: ' + s.status + ' → jadwal berikutnya', mulaiBaru: baru });
          aturTimerJadwal(cari(j.id));
        } else {
          tandai(j.id, { siaranId: '', hasil: 'selesai: ' + s.status });
          setAktif(j.id, false);
        }
        continue;
      }
      // Durasi dihitung dari waktu selesai ABSOLUT (supaya tidak reset saat FFmpeg restart).
      const durasiMs = Math.max(0, Number(s.durasiTotalDetik) || (Number(s.durasiMenit) || 0) * 60) * 1000;
      const akhirMs = Number(s.waktuSelesaiMs) ||
        ((Number(s.mulaiDurasiMs) || Number(s.mulaiMs) || Number(s.mulaiProses) || 0) + durasiMs) || 0;
      const OVERLAP_MS = 10 * 60 * 1000; // 10 menit sebelum end → mulai event berikutnya

      // OVERLAP: sebelum event ini selesai, mulai event berikutnya
      // (meski jam jadwal event berikutnya masih jauh — supaya nyambung)
      if (akhirMs && sekarang >= akhirMs - OVERLAP_MS && sekarang < akhirMs && !overlapSudahTrigger.has(j.id)) {
        // Cari event berikutnya di channel yang sama yang belum jalan
        const semua = daftar().filter(x =>
          x.channelId === j.channelId && x.aktif && !x.siaranId && x.id !== j.id && x.mulaiMs
        ).sort((a, b) => a.mulaiMs - b.mulaiMs);
        const berikutnya = semua.find(x => x.mulaiMs > (j.mulaiMs || 0));
        if (berikutnya) {
          // Hanya nyambung kalau event berikutnya memang dekat (Opsi 2).
          // Kalau jaraknya jauh (Opsi 1 jam tetap), biarkan event berikutnya mulai di jamnya sendiri.
          const selisihKeBerikutnya = (berikutnya.mulaiMs || 0) - (akhirMs || 0);
          if (selisihKeBerikutnya > 30 * 60 * 1000) {
            // terlalu jauh, jangan paksa nyambung
          } else {
          overlapSudahTrigger.add(j.id);
          logbuf.info('jadwal', `Overlap: event ${j.id} mau selesai, mulai event berikutnya ${berikutnya.id} (${berikutnya.jam})`);
          // Mulai event berikutnya lebih awal
          try {
            // Pakai logika mulai yang sama, tapi tandai sebagai overlap
            const berkasPakai = berikutnya.berkas || '';
            const sumberPakai = berikutnya.sumber || '';
            const thOv = thumbUntukMulai(berikutnya);
            const thumbPakai = thOv.thumb;
            // Hitung durasi acak ke event setelahnya
            const infoPas = durasiPasBerikutnya(berikutnya, daftar());
            const rekam = await lv.mulaiLive({
              channelId: berikutnya.channelId,
              judul: berikutnya.judul || 'Siaran terjadwal',
              deskripsi: berikutnya.deskripsi || '',
              tags: berikutnya.tags,
              kategoriId: berikutnya.kategoriId,
              privasi: berikutnya.privasi,
              orientasi: berikutnya.orientasi,
              sumber: sumberPakai,
              berkas: berkasPakai,
              loop: berikutnya.loop,
              durasiMin: infoPas ? infoPas.durasi : (berikutnya.durasiMin || berikutnya.durasiMenit || 0),
              durasiMax: infoPas ? infoPas.durasi : (berikutnya.durasiMax || berikutnya.durasiMenit || 0),
              thumbnail: thumbPakai,
              thumbnailSudahTerpasang: thOv.sudahPasang,
              autoSubtitle: !!berikutnya.autoSubtitle,
              perpanjangPenonton: !!berikutnya.perpanjangPenonton,
              subtitleJudul: berikutnya.subtitleJudul || '',
              subtitleDeskripsi: berikutnya.subtitleDeskripsi || '',
              verticalStyle: berikutnya.verticalStyle || 'blur',
              madeWithAI: !!berikutnya.madeWithAI,
              autoMulai: true, autoStop: true,
              existingBroadcast: (berikutnya.youtubeEvent && berikutnya.youtubeEvent.broadcastId) ? berikutnya.youtubeEvent : undefined
            });
            tandai(berikutnya.id, { siaranId: rekam.id, hasil: 'mulai via overlap' });
            logbuf.sukses('jadwal', `Overlap berhasil: ${berikutnya.id} mulai, siaran ${rekam.id}`);
          } catch (e) {
            logbuf.galat('jadwal', `Overlap gagal mulai ${berikutnya.id}: ${e.message}`);
            overlapSudahTrigger.delete(j.id); // biarkan coba lagi
          }
          } // end selisih check
        }
      }

      if (akhirMs && sekarang >= akhirMs) {
        try {
          await lv.hentikanLive(j.siaranId);
          hasil.dihentikan.push(j.id);
          logbuf.info('jadwal', `Jadwal ${j.id}: durasi acak ${Math.floor(durasiMs / 60000)} menit ${Math.floor((durasiMs % 60000) / 1000)} detik dari LIVE nyata habis, siaran dihentikan otomatis`);
        } catch (e) {
          logbuf.galat('jadwal', `Gagal menghentikan ${j.siaranId}: ${e.message}`);
        }
      }
      continue;
    }

    // Tidak ada siaran aktif. Kalau channel tidak dicentang pada sesi START,
    // jangan sentuh jadwalnya: jangan dipindahkan, jangan dimatikan, dan
    // jangan dibuatkan timer. Jadwal tetap tersimpan untuk sesi berikutnya.
    if (!channelDiizinkanScheduler(j.channelId)) {
      const t = timerJadwal.get(j.id);
      if (t) { clearTimeout(t); timerJadwal.delete(j.id); }
      continue;
    }

    // Jadwal ini sedang dalam proses dimulai (unduh aset / buat broadcast) → jangan disentuh,
    // supaya proses yang lama tidak salah dinilai "slot sudah lewat".
    if (sedangDimulai.has(j.id)) continue;

    // Tidak ada siaran aktif: jadwal harus menuju tepat ke waktu mulai.
    if (!j.mulaiMs) continue;

    // Jadwal masa depan: pasang timer presisi, heartbeat tetap menjadi pengaman.
    if (sekarang < j.mulaiMs) {
      aturTimerJadwal(j);
      continue;
    }

    // JADWAL YANG SUDAH LEWAT TIDAK BOLEH DICATCH-UP.
    // Contoh: jadwal 07:10 dan user baru menekan START pukul 07:44 →
    // JANGAN menyalakan live. Slot 07:10 dilewati dan jadwal harian
    // dipindahkan ke 07:10 BESOK.
    // Guard sesi juga memastikan slot yang sudah lewat sebelum tombol START
    // tidak pernah bisa lolos hanya karena proses/server terlambat.
    // Hanya toleransi sangat kecil untuk jitter timer/OS (30 detik).
    const slotSebelumSesi = sesiSchedulerMulaiMs > 0 && j.mulaiMs < sesiSchedulerMulaiMs - 30000;
    if (slotSebelumSesi) {
      hasil.dilewati.push(j.id);
      if (j.ulangHarian) {
        terapkanSettingsChannelKeJadwal(j.id);
        let baru = j.mulai;
        while (dariWIB(baru) && dariWIB(baru).getTime() <= sekarang) baru = tambahHari(baru);
        tandai(j.id, { hasil: `slot ${j.jam || j.mulai.slice(11,16)} WIB sudah terlewati sebelum START → menunggu slot berikutnya`, mulaiBaru: baru });
        aturTimerJadwal(cari(j.id));
      } else {
        setAktif(j.id, false);
        tandai(j.id, { hasil: 'slot sudah lewat sebelum START → tidak dijalankan' });
      }
      continue;
    }
    const terlambatMs = sekarang - j.mulaiMs;
    const TOLERANSI_TIMER_MS = 5 * 60 * 1000; // 5 menit toleransi
    if (terlambatMs > TOLERANSI_TIMER_MS) {
      hasil.dilewati.push(j.id);
      if (j.ulangHarian) {
        terapkanSettingsChannelKeJadwal(j.id);
        let baru = j.mulai;
        while (dariWIB(baru) && dariWIB(baru).getTime() <= sekarang) baru = tambahHari(baru);
        tandai(j.id, { hasil: `slot ${j.jam || j.mulai.slice(11,16)} WIB sudah lewat → tidak dijalankan`, mulaiBaru: baru });
        aturTimerJadwal(cari(j.id));
      } else {
        setAktif(j.id, false);
        tandai(j.id, { hasil: 'slot sudah lewat → tidak dijalankan' });
      }
      continue;
    }

    // Habis gagal mulai: tunggu bertahap (20/45/90/150 dtk, lihat jedaCobaUlangGagal) sebelum
    // mencoba lagi (selama masih dalam toleransi 5 menit), supaya tidak menghujani YouTube API.
    if ((coba_lagi_gagal.get(j.id) || 0) > sekarang) continue;

    // Izinkan beberapa live bersamaan di channel yang sama (untuk Opsi 3).
    // Batasi maksimal 8 live aktif per channel supaya tidak overload.
    const sudahJalan = cariSiaranChannel(j.channelId).filter(x => !x.abadi);
    if (sudahJalan.length >= 8) {
      hasil.dilewati.push(j.id);
      logbuf.ingat('jadwal', `Jadwal ${j.id} menunggu: channel ${j.channelId} sudah punya ${sudahJalan.length} siaran aktif`);
      continue;
    }

    sedangDimulai.add(j.id);
    const jalankanMulai = async () => {
      logbuf.info('jadwal', `Memulai jadwal ${j.id} (${j.jam}) streamKey=${j.streamKey ? 'ada' : 'tidak'}`);
      const timer = timerJadwal.get(j.id);
      if (timer) { clearTimeout(timer); timerJadwal.delete(j.id); }
      try {
        let berkasPakai = j.berkas || '';
        let sumberPakai = j.sumber || '';
        // Thumbnail IKUT SETELAN CHANNEL TERBARU (bukan salinan lama di baris jadwal).
        const th0 = thumbUntukMulai(j);
        let thumbPakai = th0.thumb;
        const folderAcak = adaFolderAcak(th0.asli)
          ? (th0.asli.folder || folderAsetChannel(j.channelId))
          : '';
        const drive = linkDriveSetelan(setelanChannel(j.channelId), j.sumber);
        if (drive) { berkasPakai = ''; sumberPakai = drive; }
        if (folderAcak) {
          const aset = pilihAcakAset(folderAcak);
          if (aset.video && !drive) { berkasPakai = aset.video; sumberPakai = ''; }
          if (!th0.sudahPasang) thumbPakai = thumbAcak(aset.folder, aset.gambar);
          logbuf.info('jadwal', `Jadwal ${j.id}: aset diacak dari ${aset.folder} → video ${path.basename(berkasPakai || '-')} · gambar ${path.basename((aset.gambar) || '-')}`);
        }
        // Simpan nama terpilih supaya tampil di kartu jadwal
        if (berkasPakai) {
          try { tandai(j.id, { videoNama: path.basename(berkasPakai) }); } catch (_) {}
        }
        if (thumbPakai && (thumbPakai.berkas || thumbPakai.file)) {
          try { tandai(j.id, { gambarNama: path.basename(thumbPakai.berkas || thumbPakai.file) }); } catch (_) {}
        }
        // Durasi acak ke event berikutnya
        const infoPas = durasiPasBerikutnya(j, daftar());
        const durasiPakai = infoPas ? infoPas.durasi : (j.durasiMin || j.durasiMenit || 0);
        // Fallback stream key dari pool channel jika jadwal tidak punya key sendiri
        let streamKeyPakai = j.streamKey || '';
        if (!streamKeyPakai && j.channelId) {
          try {
            const rs = db.getDB().exec('SELECT settings_json FROM live_channel_settings WHERE channel_id = ? LIMIT 1', [String(j.channelId)]);
            if (rs.length && rs[0].values.length) {
              const st = JSON.parse(rs[0].values[0][0] || '{}') || {};
              const keys = Array.isArray(st.streamKeys) ? st.streamKeys.filter(Boolean) : [];
              if (keys.length) streamKeyPakai = keys[Math.floor(Math.random() * keys.length)];
            }
          } catch (_) {}
        }
        const opsiLive = {
          channelId: j.channelId,
          streamKey: streamKeyPakai,
          judul: j.judul || 'Siaran terjadwal',
          deskripsi: j.deskripsi || '',
          tags: j.tags,
          kategoriId: j.kategoriId,
          privasi: j.privasi,
          orientasi: j.orientasi,
          sumber: sumberPakai,
          berkas: berkasPakai,
          loop: j.loop,
          durasiMin: durasiPakai,
          durasiMax: durasiPakai,
          thumbnail: thumbPakai,
          thumbnailSudahTerpasang: th0.sudahPasang,
          autoSubtitle: !!j.autoSubtitle,
          perpanjangPenonton: !!j.perpanjangPenonton,
          subtitleJudul: j.subtitleJudul || '',
          subtitleDeskripsi: j.subtitleDeskripsi || '',
          verticalStyle: j.verticalStyle || 'blur',
          madeWithAI: !!j.madeWithAI,
          autoMulai: true, autoStop: true,
          scheduledStartTime: new Date(j.mulaiMs).toISOString()
        };
        // Jika sudah ada event YouTube yang dibuat sebelumnya, pakai itu
        if (j.youtubeEvent && j.youtubeEvent.broadcastId && j.youtubeEvent.rtmpUrl) {
          opsiLive.existingBroadcast = j.youtubeEvent;
        }
        const rekam = await lv.mulaiLive(opsiLive);

        // Jadwal harian langsung digeser ke BESOK setelah slot hari ini dipakai.
        // Ini mencegah jadwal 07:10 hidup lagi berulang-ulang pada hari yang sama.
        // Terapkan setelan channel terbaru supaya tidak hilang saat ganti hari.
        if (j.ulangHarian) terapkanSettingsChannelKeJadwal(j.id);
        const mulaiBerikutnya = j.ulangHarian ? tambahHari(j.mulai) : j.mulai;
        tandai(j.id, {
          siaranId: rekam.id,
          hasil: terlambatMs > 0 ? `berjalan (mulai terlambat ${Math.round(terlambatMs / 1000)} detik)` : 'berjalan',
          mulaiBaru: mulaiBerikutnya
        });
        // Event YouTube sudah dipakai, kosongkan saja.
        // Pembuatan event untuk hari berikutnya dilakukan secara batch (bukan satu-satu).
        if (j.youtubeEvent) {
          try { setYoutubeEvent(j.id, null); } catch (_) {}
        }
        coba_lagi_gagal.delete(j.id);
        hitung_gagal.delete(j.id);
        hasil.dimulai.push(j.id);
        logbuf.sukses('jadwal', `Jadwal ${j.id} START pada slot ${j.jam || j.mulai.slice(11,16)} WIB${terlambatMs > 0 ? ` (recovery +${Math.round(terlambatMs/1000)}s)` : ''} — siaran ${rekam.id}`);
      } catch (e) {
        tandai(j.id, { hasil: 'gagal mulai: ' + e.message });
        hasil.dilewati.push(j.id);
        logbuf.galat('jadwal', `Jadwal ${j.id} gagal dimulai: ${e.message}`);
        if (!j.ulangHarian) setAktif(j.id, false);
        else {
          // Gagal tepat di slotnya: coba lagi lewat heartbeat setelah jeda 20 detik (masih dalam
          // toleransi 5 menit). TIDAK memasang timer baru — slot sudah lewat, timer akan langsung
          // menembak lagi tanpa jeda dan menghujani YouTube API.
          const hg = hitung_gagal.get(j.id);
          const n = (hg && hg.slot === j.mulaiMs ? hg.n : 0) + 1;
          hitung_gagal.set(j.id, { slot: j.mulaiMs, n });
          const jeda = jedaCobaUlangGagal(e, n);
          coba_lagi_gagal.set(j.id, Date.now() + jeda);
          logbuf.info('jadwal', `Jadwal ${j.id}: gagal ke-${n} pada slot ini, ${jeda >= 600000 ? 'tidak diulang (galat pasti terulang)' : 'coba lagi ' + Math.round(jeda / 1000) + ' dtk'}`);
        }
      } finally {
        sedangDimulai.delete(j.id);
      }
    };
    // Dijalankan PARALEL (tanpa await): jadwal lain yang jam mulainya sama/berdekatan tidak
    // menunggu unduhan aset / API YouTube jadwal ini, dan pemeriksaan stop tidak ikut tertahan.
    jalankanMulai();
  }
  return hasil;
}

// Timer satu-shot menuju jadwal. Heartbeat tetap berjalan sebagai pengaman,
// tetapi timer ini membuat 07:10 berarti benar-benar mengeksekusi sekitar
// 07:10:00, bukan menunggu polling 20 detik berikutnya.
function aturTimerJadwal(j) {
  if (!penjadwalAktif || !j || !j.aktif || j.siaranId || !j.mulaiMs) return;
  if (!channelDiizinkanScheduler(j.channelId)) {
    const lamaTidakDiizinkan = timerJadwal.get(j.id);
    if (lamaTidakDiizinkan) { clearTimeout(lamaTidakDiizinkan); timerJadwal.delete(j.id); }
    return;
  }
  const lama = timerJadwal.get(j.id);
  if (lama) clearTimeout(lama);
  const selisih = j.mulaiMs - Date.now();
  if (selisih <= 0) {
    timerJadwal.delete(j.id);
    setImmediate(() => periksaSekarang().catch(() => {}));
    return;
  }
  // setTimeout Node maksimal sekitar 24,8 hari. Untuk jadwal jauh,
  // bangun timer bertahap lalu pasang timer final agar tidak overflow.
  const potongan = Math.min(selisih, 2147480000);
  const t = setTimeout(() => {
    timerJadwal.delete(j.id);
    if (potongan < selisih) aturTimerJadwal(cari(j.id));
    else periksaSekarang().catch(() => {});
  }, potongan);
  t.unref?.();
  timerJadwal.set(j.id, t);
}

/** Ringkasan untuk UI: jadwal terdekat + jadwal yang sedang jalan. */
function ringkas() {
  const semua = daftar();
  const aktif = semua.filter(j => j.aktif);
  const jalan = aktif.filter(j => j.siaranId);
  const akan = aktif.filter(j => !j.siaranId && j.mulaiMs > Date.now())
    .sort((a, b) => a.mulaiMs - b.mulaiMs);
  return {
    total: semua.length,
    aktif: aktif.length,
    jalan: jalan.length,
    berikutnya: akan[0] || null,
    waktuSekarangWIB: stempelWIB()
  };
}

function mulaiPenjadwal(intervalMs = 5000) {
  pastikanTabel();
  if (penjadwal) clearInterval(penjadwal);
  penjadwalAktif = false;
  // Scheduler selalu hidup sebagai mesin waktu, tetapi TIDAK BERHAK menyalakan
  // live sampai user menekan START. Ini mencegah slot lama (mis. 07:10)
  // tiba-tiba tayang ketika aplikasi dibuka pukul 07:44.
  penjadwal = setInterval(() => { if (penjadwalAktif) periksaSekarang().catch(() => {}); }, Math.max(1000, Number(intervalMs) || 5000));
  penjadwal.unref?.();
  return penjadwal;
}

function mulaiJadwal(channelIds) {
  pastikanTabel();
  // STOP menghentikan heartbeat. Saat START ditekan lagi, hidupkan kembali
  // mesinnya supaya START → STOP → START tetap bekerja normal.
  if (!penjadwal) mulaiPenjadwal(5000);
  // Setiap klik START adalah sesi baru. UI mengirim daftar channel yang
  // dicentang. Tanpa argumen, pertahankan kompatibilitas API lama = semua.
  if (Array.isArray(channelIds)) {
    schedulerChannelIds = new Set(channelIds.map(x => String(x || '').trim()).filter(Boolean));
  } else {
    schedulerChannelIds = null;
  }
  if (schedulerChannelIds && schedulerChannelIds.size === 0) {
    throw new Error('Centang minimal satu channel untuk menjalankan auto live harian.');
  }

  // START adalah aba-aba eksplisit dari user. Sebelum fungsi ini dipanggil,
  // scheduler hanya siap sebagai mesin waktu dan TIDAK boleh membuat live.
  sesiSchedulerMulaiMs = Date.now();
  penjadwalAktif = true;
  // Sesi baru boleh mengganti pilihan channel, jadi timer lama wajib dibuang.
  bersihkanTimerScheduler();
  // Jadwal yang sudah lewat DILEWATI, bukan catch-up. Timer hanya dipasang
  // untuk slot yang benar-benar masih berada di masa depan.
  periksaSekarang().catch(() => {});
  simpanStatusScheduler(); // simpan supaya survive restart
  return { aktif: true, channelIds: schedulerChannelIds ? [...schedulerChannelIds] : null, ...ringkas() };
}

function statusPenjadwal() {
  return { aktif: !!penjadwalAktif, channelIds: schedulerChannelIds ? [...schedulerChannelIds] : null, ...ringkas() };
}

function hentikanPenjadwal() {
  penjadwalAktif = false;
  try { hentikanSemuaLiveAbadi('penjadwal dihentikan'); } catch (_) {}
  sesiSchedulerMulaiMs = 0;
  schedulerChannelIds = null;
  if (penjadwal) clearInterval(penjadwal);
  penjadwal = null;
  bersihkanTimerScheduler();
  try {
    const db = require('./db');
    db.getDB().run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", ['jadwal_scheduler_aktif', '0']);
    db.getDB().run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", ['jadwal_scheduler_channels', '']);
    db.saveDB();
    logbuf.info('jadwal', 'Status scheduler dihentikan dan disimpan sebagai non-aktif');
  } catch (e) {
    logbuf.peringatan('jadwal', 'Gagal bersihkan status scheduler: ' + e.message);
  }
}

function isiSalinan(sumber, { channelId, jam, mulai, aset }) {
  return {
    channelId,
    judul: sumber.judul,
    deskripsi: sumber.deskripsi,
    tags: sumber.tags,
    kategoriId: sumber.kategoriId,
    privasi: sumber.privasi,
    orientasi: sumber.orientasi,
    sumber: '',
    berkas: (aset && aset.video) || sumber.berkas,
    mulai,
    jam,
    durasiMenit: sumber.durasiMenit,
    durasiMin: sumber.durasiMin,
    durasiMax: sumber.durasiMax,
    ulangHarian: true,
    loop: sumber.loop,
    aktif: true,
    thumbnail: thumbAcak(aset && aset.folder, aset && aset.gambar),
    autoSubtitle: sumber.autoSubtitle,
    perpanjangPenonton: sumber.perpanjangPenonton,
    subtitleJudul: sumber.subtitleJudul,
    subtitleDeskripsi: sumber.subtitleDeskripsi,
    verticalStyle: sumber.verticalStyle
  };
}

function mulaiUntukJam(jam) {
  const j = String(jam || '').slice(0, 5);
  const hari = stempelWIB().slice(0, 10);
  let mulai = `${hari}T${j}`;
  const d = dariWIB(mulai);
  if (!d || d.getTime() <= Date.now() + 60000) mulai = tambahHari(mulai, 1);
  return mulai;
}

function daftarIdChannel() {
  const id = [];
  try {
    const rs = db.getDB().exec('SELECT id FROM channels');
    if (rs[0] && rs[0].values) rs[0].values.forEach(v => { if (v[0]) id.push(String(v[0])); });
  } catch (_) {}
  return id;
}

/**
 * Salin SETINGAN (judul, video acak, gambar acak, durasi, dll)
 * ke slot jadwal yang SUDAH ADA.
 *
 * Jam TIDAK pernah disalin / diganti / dibuat baru.
 * jam 01:00 tetap 01:00, jam 02:00 tetap 02:00.
 *
 * sasaran:
 *   'jam' → slot lain di channel yang sama saja
 *   'profil' → DILARANG untuk auto-live karena tiap channel harus independen.
 */
function diDalamFolderChannel(dir, root) {
  const a = path.resolve(dir);
  const b = path.resolve(root);
  return a === b || a.startsWith(b + path.sep);
}

function salinKeSemua(sumberId, { sasaran = 'jam', folder, folderVideo, folderGambar } = {}) {
  if (sasaran !== 'jam') throw new Error('Copy to all hanya berlaku untuk jam dalam channel yang sama.');
  const sumber = cari(sumberId);
  if (!sumber) throw new Error('Jadwal sumber tidak ditemukan');

  const channelId = String(sumber.channelId || '');
  const rootChannel = path.resolve(folderAsetChannel(channelId));
  const dirVideo = path.resolve(String(folderVideo || folder || rootChannel));
  const dirGambar = path.resolve(String(folderGambar || folderVideo || folder || rootChannel));
  if (!diDalamFolderChannel(dirVideo, rootChannel)) {
    throw new Error('Folder video Copy harus berada di folder aset channel yang sedang dipilih.');
  }
  if (!diDalamFolderChannel(dirGambar, rootChannel)) {
    throw new Error('Folder gambar Copy harus berada di folder aset channel yang sedang dipilih.');
  }

  const cekVideo = daftarAsetFolder(dirVideo);
  const cekGambar = daftarAsetFolder(dirGambar);
  const cek = { folder: dirVideo, video: cekVideo.video, gambar: cekGambar.gambar };
  const semua = daftar().filter(j => String(j.channelId || '') === channelId && j.ulangHarian);
  const tujuan = semua.slice();
  if (!tujuan.length) throw new Error('Tidak ada jadwal harian di channel ini.');

  // Jumlah aset TIDAK harus sama dengan jumlah jadwal.
  // Copy to all memang dimaksudkan untuk mengacak aset dari folder channel
  // dan boleh memakai ulang aset bila jumlah jadwal lebih banyak.
  // Agar distribusinya tetap bervariasi, aset di-shuffle lalu dipakai berulang
  // per putaran (cycle). Jika hanya ada satu file, file itu tentu bisa muncul
  // di semua jadwal. Tidak pernah mengambil aset dari channel lain.
  const acak = arr => {
    const out = [...arr];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  function deckBerulang(items, jumlah) {
    if (!items.length) return Array(jumlah).fill('');
    const hasil = [];
    let deck = [];
    let terakhir = '';
    while (hasil.length < jumlah) {
      deck = acak(items);
      // Jika memungkinkan, jangan ulang file yang sama tepat setelah putaran
      // sebelumnya selesai. Ini membuat hasil tetap terasa acak walau aset sedikit.
      if (deck.length > 1 && deck[0] === terakhir) {
        [deck[0], deck[1]] = [deck[1], deck[0]];
      }
      for (const item of deck) {
        if (hasil.length >= jumlah) break;
        hasil.push(item);
        terakhir = item;
      }
    }
    return hasil;
  }

  const deckVideo = cek.video.length ? deckBerulang(cek.video, tujuan.length) : [];
  const deckGambar = cek.gambar.length ? deckBerulang(cek.gambar, tujuan.length) : [];
  const hasil = [];

  // Template settings berasal dari slot yang dipilih.
  // Jam setiap slot TETAP milik slot itu (isi satu-satu / jam massal tidak diubah).
  // Video & gambar diacak per jam dari folder channel.
  for (let i = 0; i < tujuan.length; i++) {
    const t = tujuan[i];
    const jamTetap = t.jam || (t.mulai || '').slice(11, 16);
    const mulaiTetap = t.mulai;
    const video = deckVideo[i] || t.berkas || sumber.berkas || '';
    const gambar = deckGambar[i] || '';
    const isi = isiSalinan(sumber, {
      channelId,
      jam: jamTetap,
      mulai: mulaiTetap,
      aset: { folder: dirVideo, video, gambar }
    });
    isi.jam = jamTetap;
    isi.mulai = mulaiTetap;
    if (gambar) {
      isi.thumbnail = { mode: 'single', berkas: gambar, folder: dirGambar, acakVideo: false };
    } else if (t.thumbnail && t.thumbnail.berkas) {
      isi.thumbnail = { mode: 'single', berkas: t.thumbnail.berkas, acakVideo: false };
    } else {
      isi.thumbnail = t.thumbnail || null;
    }
    const row = ubah(t.id, isi);
    hasil.push({
      id: row && row.id,
      channelId,
      jam: jamTetap,
      video: path.basename((row && row.berkas) || video || ''),
      gambar: path.basename((row && row.gambarNama) || gambar || '')
    });
  }

  logbuf.sukses('jadwal', `Copy setelan channel ${channelId}: ${hasil.length} slot, jam tetap, video acak dari ${dirVideo}, gambar acak dari ${dirGambar}`);
  return {
    ok: true,
    sasaran: 'jam',
    folder: dirVideo,
    folderVideo: dirVideo,
    folderGambar: dirGambar,
    channelId,
    sumberId: sumber.id,
    jumlahVideo: cek.video.length,
    jumlahGambar: cek.gambar.length,
    asetBolehDiulang: true,
    jumlah: hasil.length,
    hasil
  };
}


// ── Buat event YouTube untuk hari berikutnya secara BATCH (semua sekaligus) ──
let lastBatchDate = '';
let batchSedangJalan = false;
const channelEventAktif = new Set(); // channel yang user sudah tekan "Buat Event"
async function buatEventBatchHariBerikutnya() {
  if (batchSedangJalan) return;
  const hariIni = stempelWIB().slice(0, 10);
  if (lastBatchDate === hariIni) return; // sudah jalan hari ini
  // Hanya jalan setelah jam 05:00 WIB supaya tidak terlalu pagi
  const jamSekarang = Number(stempelWIB().slice(11, 13));
  if (jamSekarang < 5) return;

  const sekarang = Date.now();
  const semua = daftar().filter(j => {
    if (!j.ulangHarian || !j.aktif) return false;
    if (!channelEventAktif.has(String(j.channelId))) return false; // hanya channel yang diaktifkan
    if (j.youtubeEvent && j.youtubeEvent.broadcastId) return false; // sudah ada event
    // Hanya buat untuk jadwal yang mulai-nya masih di masa depan
    const d = dariWIB(j.mulai);
    if (!d || d.getTime() < sekarang - 60000) return false;
    return true;
  });
  if (!semua.length) { lastBatchDate = hariIni; return; }

  // Kelompokkan per channel
  const perChannel = new Map();
  for (const j of semua) {
    const cid = String(j.channelId);
    if (!perChannel.has(cid)) perChannel.set(cid, []);
    perChannel.get(cid).push(j);
  }

  batchSedangJalan = true;
  try {
  const liveMod = require('./live');
  let berhasil = 0;
  for (const [cid, list] of perChannel) {
    // Urutkan berdasarkan jam supaya nomor judul konsisten (paling pagi = 1)
    list.sort((a, b) => String(a.jam || a.mulai || '').localeCompare(String(b.jam || b.mulai || '')));
    let noEvent = 1;
    const spintax = require('./spintax');
    for (const j of list) {
      try {
        // Baca ulang dari DB, lewati kalau sudah ada event
        const fresh = cari(j.id);
        if (fresh && fresh.youtubeEvent && fresh.youtubeEvent.broadcastId) {
          noEvent++;
          continue;
        }
        // Terapkan setelan channel terbaru sebelum buat event hari berikutnya
        terapkanSettingsChannelKeJadwal(j.id);
        // Baca ulang setelah terapkan settings
        const jBaru = cari(j.id) || j;
        const d = dariWIB(jBaru.mulai || j.mulai);
        if (!d) continue;

        // Pilih thumbnail SEGAR sesuai setelan (penting untuk mode folder/acak).
        // Kalau mode folder atau acakVideo, pilih gambar baru setiap hari.
        const thumbCfgBatch = thumbSetelan(jBaru.channelId || j.channelId, jBaru.thumbnail);
        let thumbUntukEvent = thumbCfgBatch;
        if (thumbUntukEvent && (thumbUntukEvent.mode === 'folder' || thumbUntukEvent.acakVideo || (thumbUntukEvent.folder && !thumbUntukEvent.berkas))) {
          try {
            const folder = thumbUntukEvent.folder || folderAsetChannel(jBaru.channelId);
            const aset = pilihAcakAset(folder);
            if (aset.gambar) {
              thumbUntukEvent = { mode: 'single', berkas: aset.gambar, folder: aset.folder, acakVideo: true };
              logbuf.info('jadwal', `Batch: thumbnail baru dipilih untuk ${j.id} → ${path.basename(aset.gambar)}`);
            }
          } catch (e) {
            logbuf.peringatan('jadwal', `Gagal pilih thumbnail acak untuk batch ${j.id}: ${e.message}`);
          }
        }

        // Selesaikan spintax dulu, baru tambah nomor
        const judulSpin = spintax.susun(String(jBaru.judul || j.judul || 'Siaran'));
        const judulNomor = String(judulSpin || '').slice(0, 100);
        const br = await liveMod.siapkanSiaranOtomatis(jBaru.channelId || j.channelId, {
          judul: judulNomor,
          deskripsi: jBaru.deskripsi || j.deskripsi,
          tags: jBaru.tags || j.tags,
          kategoriId: jBaru.kategoriId || j.kategoriId,
          privasi: jBaru.privasi || j.privasi,
          orientasi: jBaru.orientasi || j.orientasi,
          thumbnail: thumbUntukEvent,
          scheduledStartTime: d.toISOString(),
          autoMulai: true,
          autoStop: true,
          madeWithAI: !!(jBaru.madeWithAI || j.madeWithAI)
        });
        setYoutubeEvent(j.id, {
          broadcastId: br.broadcastId,
          streamId: br.streamId,
          rtmpUrl: br.rtmpUrl,
          streamKey: br.streamKey,
          watchUrl: br.watchUrl,
          dibuat: Date.now(),
          ...infoThumbEvent(thumbCfgBatch, br)
        });
        if (br.thumbnail && br.thumbnail.terpasang && br.thumbnail.nama) {
          try { tandai(j.id, { gambarNama: br.thumbnail.nama }); } catch (_) {}
        }
        berhasil++;
        logbuf.sukses('jadwal', `Batch event: ${j.id} (${j.jam}) → ${br.broadcastId}`);
        noEvent++;
      } catch (e) {
        logbuf.galat('jadwal', `Batch event gagal ${j.id}: ${e.message}`);
      }
    }
  }
  lastBatchDate = hariIni;
  if (berhasil) logbuf.sukses('jadwal', `Batch selesai: ${berhasil} event YouTube dibuat untuk hari berikutnya`);
  } finally {
    batchSedangJalan = false;
  }
}



function aktifkanEventChannel(channelId) {
  if (channelId) channelEventAktif.add(String(channelId));
}

module.exports = {
  pastikanTabel, daftar, cari, tambah, ubah, hapus, setAktif,
  periksaSekarang, ringkas, mulaiPenjadwal, mulaiJadwal, statusPenjadwal, hentikanPenjadwal,
  resumePenjadwalJikaAktif,
  cariSiaranChannel, salinKeSemua, ubahSetelan, folderUnggahan, folderAsetChannel, pilihAcakAset, daftarAsetFolder,
  stempelWIB, dariWIB, tambahHari, setYoutubeEvent, aktifkanEventChannel,
  isiNamaFileAcak, sinkronLiveAbadi, rencanaThumb, thumbSetelan, infoThumbEvent
};
