const initSQL = require('sql.js');
const fs = require('fs');
const path = require('path');

let db = null;
let dbPath = null;
let SQLRuntime = null;

async function initDB(dataDir) {
  dbPath = path.join(dataDir, 'ytmads.sqlite');
  const SQL = await initSQL();
  SQLRuntime = SQL;

  if (fs.existsSync(dbPath)) {
    const buf = fs.readFileSync(dbPath);
    db = new SQL.Database(buf);
  } else {
    db = new SQL.Database();
  }

  // Create all tables
  db.run(`CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    rtmp_url TEXT DEFAULT '',
    stream_key TEXT DEFAULT '',
    youtube_client_id TEXT DEFAULT '',
    youtube_client_secret TEXT DEFAULT '',
    youtube_channel_id TEXT DEFAULT '',
    youtube_channel_name TEXT DEFAULT '',
    thumbnail TEXT DEFAULT '',
    subscriber_count INTEGER DEFAULT 0,
    video_count INTEGER DEFAULT 0,
    status TEXT DEFAULT 'active',
    created_at TEXT DEFAULT (datetime('now'))
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS oauth_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL,
    youtube_channel_id TEXT DEFAULT '',
    youtube_channel_name TEXT DEFAULT '',
    access_token TEXT DEFAULT '',
    refresh_token TEXT DEFAULT '',
    expiry_date INTEGER DEFAULT 0,
    scope TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (channel_id) REFERENCES channels(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT,
    title TEXT DEFAULT '',
    description TEXT DEFAULT '',
    file_path TEXT NOT NULL,
    file_name TEXT NOT NULL,
    file_size INTEGER DEFAULT 0,
    duration REAL DEFAULT 0,
    thumbnail_path TEXT DEFAULT '',
    status TEXT DEFAULT 'ready',
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (channel_id) REFERENCES channels(id)
  )`);

  // Pengaturan Live Streaming permanen per channel.
  // Tidak ada baris = channel baru/belum disetel => form harus kosong.
  db.run(`CREATE TABLE IF NOT EXISTS live_channel_settings (
    channel_id TEXT PRIMARY KEY,
    settings_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (channel_id) REFERENCES channels(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS live_streams (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    channel_name TEXT DEFAULT '',
    video_file TEXT DEFAULT '',
    video_title TEXT DEFAULT '',
    title TEXT DEFAULT '',
    description TEXT DEFAULT '',
    stream_key TEXT DEFAULT '',
    rtmp_url TEXT DEFAULT '',
    status TEXT DEFAULT 'stopped',
    broadcast_id TEXT DEFAULT '',
    youtube_stream_id TEXT DEFAULT '',
    auto_broadcast INTEGER DEFAULT 0,
    viewer_count INTEGER DEFAULT 0,
    fps INTEGER DEFAULT 0,
    bitrate TEXT DEFAULT '0 kb/s',
    speed TEXT DEFAULT '0x',
    error TEXT DEFAULT '',
    ffmpeg_pid INTEGER DEFAULT 0,
    video_bitrate TEXT DEFAULT '2500k',
    audio_bitrate TEXT DEFAULT '128k',
    resolution TEXT DEFAULT '1920x1080',
    monetization INTEGER DEFAULT 0,
    started_at TEXT,
    stopped_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (channel_id) REFERENCES channels(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS queue_items (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    video_file TEXT NOT NULL,
    title TEXT DEFAULT '',
    description TEXT DEFAULT '',
    thumbnail_url TEXT DEFAULT '',
    tags TEXT DEFAULT '[]',
    stream_key TEXT DEFAULT '',
    duration INTEGER DEFAULT 43200000,
    privacy TEXT DEFAULT 'unlisted',
    category_id TEXT DEFAULT '10',
    monetization INTEGER DEFAULT 0,
    vertical INTEGER DEFAULT 0,
    vertical_style TEXT DEFAULT 'blur',
    resolution TEXT DEFAULT '1920x1080',
    item_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (channel_id) REFERENCES channels(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS queue_config (
    channel_id TEXT PRIMARY KEY,
    gap_duration INTEGER DEFAULT 3600000,
    active INTEGER DEFAULT 0,
    current_index INTEGER DEFAULT 0,
    FOREIGN KEY (channel_id) REFERENCES channels(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS analytics_cache (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT,
    metric_type TEXT,
    data TEXT,
    fetched_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (channel_id) REFERENCES channels(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS stream_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT,
    channel_name TEXT DEFAULT '',
    stream_id TEXT DEFAULT '',
    event TEXT DEFAULT '',
    message TEXT DEFAULT '',
    details TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now'))
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS process_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level TEXT DEFAULT 'info',
    source TEXT DEFAULT '',
    message TEXT DEFAULT '',
    details TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now'))
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS license (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    key TEXT NOT NULL,
    activated_at TEXT DEFAULT (datetime('now')),
    expires_at TEXT,
    machine_id TEXT DEFAULT ''
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT DEFAULT ''
  )`);

  // Tabel profil Chrome (1 channel = 1 profil) — cerminan folder profiles/
  db.run(`CREATE TABLE IF NOT EXISTS chrome_profiles (
    slug TEXT PRIMARY KEY,
    nama TEXT DEFAULT '',
    label TEXT DEFAULT '',
    catatan TEXT DEFAULT '',
    start_url TEXT DEFAULT 'https://www.youtube.com',
    user_agent TEXT DEFAULT '',
    proxy TEXT DEFAULT '',
    debug_port INTEGER DEFAULT 0,
    channel_id TEXT DEFAULT '',
    youtube_channel_id TEXT DEFAULT '',
    youtube_channel_name TEXT DEFAULT '',
    google_email TEXT DEFAULT '',
    dibuat TEXT DEFAULT (datetime('now')),
    terakhir_dibuka TEXT,
    deteksi_terakhir TEXT
  )`);

  // Tabel analytic per channel (cache hasil tarik Analytics API)
  db.run(`CREATE TABLE IF NOT EXISTS analytic_snapshot (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profil TEXT DEFAULT '',
    channel_id TEXT DEFAULT '',
    tanggal TEXT DEFAULT '',
    dilihat INTEGER DEFAULT 0,
    ditonton_jam REAL DEFAULT 0,
    subscriber INTEGER DEFAULT 0,
    subscriber_delta INTEGER DEFAULT 0,
    video INTEGER DEFAULT 0,
    pendapatan REAL DEFAULT 0,
    sumber TEXT DEFAULT 'youtube-analytics',
    ditarik TEXT DEFAULT (datetime('now'))
  )`);

  // Migrate: add monetization column to queue_items if missing
  try {
    const cols = db.exec("PRAGMA table_info(queue_items)");
    const colNames = cols[0] ? cols[0].values.map(r => r[1]) : [];
    if (!colNames.includes('monetization')) {
      db.run("ALTER TABLE queue_items ADD COLUMN monetization INTEGER DEFAULT 0");
    }
  } catch (e) { /* column already exists */ }

  // Migrate: add monetization column to live_streams if missing
  try {
    const cols = db.exec("PRAGMA table_info(live_streams)");
    const colNames = cols[0] ? cols[0].values.map(r => r[1]) : [];
    if (!colNames.includes('monetization')) {
      db.run("ALTER TABLE live_streams ADD COLUMN monetization INTEGER DEFAULT 0");
    }
  } catch (e) { /* column already exists */ }

  // Migrate: kolom mode vertikal (9:16 / layar HP) pada queue_items
  try {
    const cols = db.exec("PRAGMA table_info(queue_items)");
    const colNames = cols[0] ? cols[0].values.map(r => r[1]) : [];
    if (!colNames.includes('vertical')) {
      db.run("ALTER TABLE queue_items ADD COLUMN vertical INTEGER DEFAULT 0");
    }
    if (!colNames.includes('vertical_style')) {
      db.run("ALTER TABLE queue_items ADD COLUMN vertical_style TEXT DEFAULT 'blur'");
    }
    if (!colNames.includes('resolution')) {
      db.run("ALTER TABLE queue_items ADD COLUMN resolution TEXT DEFAULT '1920x1080'");
    }
  } catch (e) { /* column already exists */ }

  // Migrate: kolom lisensi online + kunci device
  try {
    const cols = db.exec("PRAGMA table_info(license)");
    const ada = cols[0] ? cols[0].values.map(r => r[1]) : [];
    const tambah = [
      ['email', "ALTER TABLE license ADD COLUMN email TEXT DEFAULT ''"],
      ['device_id', "ALTER TABLE license ADD COLUMN device_id TEXT DEFAULT ''"],
      ['device_limit', "ALTER TABLE license ADD COLUMN device_limit INTEGER DEFAULT 1"],
      ['last_verified', "ALTER TABLE license ADD COLUMN last_verified TEXT"],
      ['server_status', "ALTER TABLE license ADD COLUMN server_status TEXT DEFAULT 'belum-diverifikasi'"],
      ['server_pesan', "ALTER TABLE license ADD COLUMN server_pesan TEXT DEFAULT ''"],
      ['nama_pemilik', "ALTER TABLE license ADD COLUMN nama_pemilik TEXT DEFAULT ''"]
    ];
    for (const [nama, sql] of tambah) {
      if (!ada.includes(nama)) db.run(sql);
    }
  } catch (e) { /* sudah ada */ }

  // Migrate: penghitung umur refresh token (untuk peringatan batas 7 hari
  // aplikasi Google Cloud berstatus "Testing")
  try {
    const tk = db.exec("PRAGMA table_info(oauth_tokens)");
    const adaTk = tk[0] ? tk[0].values.map(r => r[1]) : [];
    if (!adaTk.includes('refresh_diterbitkan')) {
      db.run("ALTER TABLE oauth_tokens ADD COLUMN refresh_diterbitkan TEXT DEFAULT ''");
    }
    if (!adaTk.includes('credential_id')) {
      db.run("ALTER TABLE oauth_tokens ADD COLUMN credential_id TEXT DEFAULT ''");
    }
  } catch (_) {}

  // ── Migrasi kredensial OAuth unik per channel + kuota API ───────────
  //  Credential dikelola di menu Setting. Satu credential hanya boleh
  //  dimiliki satu channel; satu channel boleh memiliki beberapa credential berbeda.
  db.run(`CREATE TABLE IF NOT EXISTS oauth_credentials (
    id TEXT PRIMARY KEY,
    label TEXT DEFAULT '',
    client_id TEXT DEFAULT '',
    client_secret TEXT DEFAULT '',
    catatan TEXT DEFAULT '',
    aktif INTEGER DEFAULT 1,
    dibuat TEXT DEFAULT (datetime('now'))
  )`);

  // Pemakaian kuota harian per kredensial (YouTube Data API = 10.000 unit/hari).
  // Dicatat lokal setiap panggilan API supaya UI bisa menampilkan
  // sisa/total secara realtime — Google tidak menyediakan endpoint kuota.
  db.run(`CREATE TABLE IF NOT EXISTS api_kuota (
    credential_id TEXT NOT NULL,
    tanggal TEXT NOT NULL,
    unit INTEGER DEFAULT 0,
    panggilan INTEGER DEFAULT 0,
    PRIMARY KEY (credential_id, tanggal)
  )`);

  // Channel boleh menunjuk kredensial milik menu Setting
  try {
    const kc = db.exec("PRAGMA table_info(channels)");
    const adaKc = kc[0] ? kc[0].values.map(r => r[1]) : [];
    if (!adaKc.includes('credential_id')) {
      db.run("ALTER TABLE channels ADD COLUMN credential_id TEXT DEFAULT ''");
    }
  } catch (_) { /* sudah ada */ }

  // 1 channel ↔ beberapa credential unik; 1 credential ↔ 1 channel
  db.run(`CREATE TABLE IF NOT EXISTS channel_credentials (
    channel_id TEXT NOT NULL,
    credential_id TEXT NOT NULL,
    urutan INTEGER DEFAULT 0,
    PRIMARY KEY (channel_id, credential_id)
  )`);
  try { db.run('CREATE UNIQUE INDEX IF NOT EXISTS ux_channel_credentials_credential ON channel_credentials(credential_id)'); } catch (_) {}
  try {
    const lama = db.exec("SELECT id, credential_id FROM channels WHERE credential_id IS NOT NULL AND credential_id <> ''");
    if (lama[0] && lama[0].values) {
      lama[0].values.forEach(v => {
        try {
          db.run('INSERT OR IGNORE INTO channel_credentials (channel_id, credential_id, urutan) VALUES (?, ?, 0)', [v[0], v[1]]);
        } catch (_) {}
      });
    }
  } catch (_) {}

  try {
    const kq = db.exec("PRAGMA table_info(api_kuota)");
    const adaKq = kq[0] ? kq[0].values.map(r => r[1]) : [];
    if (!adaKq.includes('habis')) {
      db.run('ALTER TABLE api_kuota ADD COLUMN habis INTEGER DEFAULT 0');
    }
    if (!adaKq.includes('alasan_habis')) {
      db.run("ALTER TABLE api_kuota ADD COLUMN alasan_habis TEXT DEFAULT ''");
    }
  } catch (_) {}

  // ── Dedup OAuth credentials by Client ID ────────────────────────────
  // Satu Google OAuth Client ID = satu credential di aplikasi.
  // Versi lama dapat membuat beberapa row dengan ID internal berbeda
  // tetapi Client ID Google yang sama. Ini membuat credential yang sama
  // muncul berkali-kali pada kartu channel. Rapikan data lama sekali saat
  // startup, lalu pasang UNIQUE index agar tidak bisa terulang lagi.
  try {
    const rows = db.exec(
      `SELECT id, client_id, label, dibuat
         FROM oauth_credentials
        WHERE TRIM(COALESCE(client_id, '')) <> ''
        ORDER BY rowid`
    );
    const seenClient = new Map();

    if (rows[0] && rows[0].values) {
      for (const v of rows[0].values) {
        const id = String(v[0] || '').trim();
        const clientId = String(v[1] || '').trim();
        if (!id || !clientId) continue;

        const key = clientId.toLowerCase();
        if (!seenClient.has(key)) {
          // Normalisasi whitespace pada row yang dipertahankan.
          db.run('UPDATE oauth_credentials SET client_id = ? WHERE id = ?', [clientId, id]);
          seenClient.set(key, id);
          continue;
        }

        const survivor = seenClient.get(key);
        if (!survivor || survivor === id) continue;

        // 1) Pindahkan token ke credential yang dipertahankan.
        try {
          db.run(
            'UPDATE oauth_tokens SET credential_id = ? WHERE credential_id = ?',
            [survivor, id]
          );
        } catch (_) {}

        // 2) Gabungkan statistik kuota harian ke credential yang dipertahankan.
        try {
          const q = db.exec(
            'SELECT tanggal, unit, panggilan, habis, alasan_habis FROM api_kuota WHERE credential_id = ?',
            [id]
          );
          if (q[0] && q[0].values) {
            for (const r of q[0].values) {
              const tanggal = String(r[0] || '');
              const unit = Number(r[1] || 0);
              const panggilan = Number(r[2] || 0);
              const habis = Number(r[3] || 0);
              const alasan = String(r[4] || '');
              if (!tanggal) continue;

              const existing = db.exec(
                'SELECT unit, panggilan, habis, alasan_habis FROM api_kuota WHERE credential_id = ? AND tanggal = ?',
                [survivor, tanggal]
              );
              if (existing[0] && existing[0].values && existing[0].values.length) {
                const e = existing[0].values[0];
                db.run(
                  `UPDATE api_kuota
                      SET unit = ?, panggilan = ?, habis = MAX(habis, ?),
                          alasan_habis = CASE WHEN ? <> '' THEN ? ELSE alasan_habis END
                    WHERE credential_id = ? AND tanggal = ?`,
                  [
                    Number(e[0] || 0) + unit,
                    Number(e[1] || 0) + panggilan,
                    habis,
                    alasan, alasan,
                    survivor, tanggal
                  ]
                );
              } else {
                db.run(
                  `INSERT INTO api_kuota
                    (credential_id, tanggal, unit, panggilan, habis, alasan_habis)
                   VALUES (?, ?, ?, ?, ?, ?)`,
                  [survivor, tanggal, unit, panggilan, habis, alasan]
                );
              }
            }
          }
        } catch (_) {}

        // 3) Pindahkan assignment channel. Satu credential hanya boleh
        //    punya satu owner, jadi jika survivor sudah punya owner,
        //    assignment duplicate cukup dibuang.
        try {
          const ownerSurvivor = db.exec(
            'SELECT channel_id FROM channel_credentials WHERE credential_id = ? ORDER BY rowid LIMIT 1',
            [survivor]
          );
          const owner = ownerSurvivor[0] && ownerSurvivor[0].values && ownerSurvivor[0].values.length
            ? String(ownerSurvivor[0].values[0][0] || '')
            : '';

          const oldAssignments = db.exec(
            'SELECT channel_id, urutan FROM channel_credentials WHERE credential_id = ? ORDER BY rowid',
            [id]
          );

          if (oldAssignments[0] && oldAssignments[0].values) {
            for (const r of oldAssignments[0].values) {
              const channelId = String(r[0] || '').trim();
              const urutan = Number(r[1] || 0);
              if (!channelId) continue;

              if (!owner) {
                try {
                  db.run(
                    'INSERT OR IGNORE INTO channel_credentials (channel_id, credential_id, urutan) VALUES (?, ?, ?)',
                    [channelId, survivor, urutan]
                  );
                } catch (_) {}
              }
            }
          }
          db.run('DELETE FROM channel_credentials WHERE credential_id = ?', [id]);
        } catch (_) {}

        // 4) Pointer legacy juga diarahkan ke survivor sebelum dibersihkan
        //    oleh migrasi channel_credentials.
        try {
          db.run(
            'UPDATE channels SET credential_id = ? WHERE credential_id = ?',
            [survivor, id]
          );
        } catch (_) {}

        // 5) Hapus row credential duplicate.
        db.run('DELETE FROM oauth_credentials WHERE id = ?', [id]);
      }
    }

    // Tolak duplicate Client ID pada level database. Partial index dipakai
    // supaya row legacy yang Client ID-nya kosong tetap diperbolehkan.
    db.run(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_oauth_credentials_client_id
      ON oauth_credentials(client_id COLLATE NOCASE)
      WHERE TRIM(client_id) <> ''
    `);
  } catch (e) {
    console.error('[DB] OAuth credential dedupe error:', e.message);
  }

  // Analytic: tayangan 48 jam terakhir (kolom tersendiri, permintaan user)
  try {
    const ka = db.exec("PRAGMA table_info(analytic_snapshot)");
    const adaKa = ka[0] ? ka[0].values.map(r => r[1]) : [];
    if (!adaKa.includes('dilihat_48j')) {
      db.run("ALTER TABLE analytic_snapshot ADD COLUMN dilihat_48j INTEGER DEFAULT 0");
    }
    if (!adaKa.includes('jam_tayang')) {
      db.run("ALTER TABLE analytic_snapshot ADD COLUMN jam_tayang REAL DEFAULT 0");
    }
  } catch (_) { /* sudah ada */ }

  // ── Migrasi 2026-09-21: Channel + Akun Google + Profil Chrome = SATU ──
  //  Permintaan user: "Channel & Akun Google dan Profil Chrome datanya
  //  jadi satu... biar login email + login auth pakai dari profil sesuai
  //  channelnya". Jadi identitas Google disimpan di baris channel itu
  //  sendiri, bukan di tempat terpisah.
  try {
    const kc2 = db.exec("PRAGMA table_info(channels)");
    const ada2 = kc2[0] ? kc2[0].values.map(r => r[1]) : [];
    if (!ada2.includes('google_email')) db.run("ALTER TABLE channels ADD COLUMN google_email TEXT DEFAULT ''");
    if (!ada2.includes('profile_slug')) db.run("ALTER TABLE channels ADD COLUMN profile_slug TEXT DEFAULT ''");
    if (!ada2.includes('user_agent')) db.run("ALTER TABLE channels ADD COLUMN user_agent TEXT DEFAULT ''");
    if (!ada2.includes('user_agent_kode')) db.run("ALTER TABLE channels ADD COLUMN user_agent_kode TEXT DEFAULT ''");
  } catch (_) { /* sudah ada */ }

  // Jadwal refresh analytic harian (00:00 WIB) + penanda terakhir jalan
  db.run(`CREATE TABLE IF NOT EXISTS analytic_jadwal (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    jam_wib TEXT DEFAULT '00:00',
    aktif INTEGER DEFAULT 1,
    terakhir TEXT DEFAULT '',
    hasil TEXT DEFAULT ''
  )`);
  try {
    db.run("INSERT OR IGNORE INTO analytic_jadwal (id, jam_wib, aktif) VALUES (1, '00:00', 1)");
  } catch (_) { /* sudah ada */ }

  saveDB();
  return db;
}

// Setelan disimpan hanya saat ada perubahan (input/hapus). Penulisan
// digabung dan tidak memblokir proses. sql.js mengekspor SELURUH berkas,
// jadi writeFileSync di tiap log membuat Node ~70% CPU meski FFmpeg copy.
let timerSimpan = null;
let sedangTulis = false;
let kotor = false;

function saveDB() {
  if (!db || !dbPath) return;
  kotor = true;
  if (timerSimpan) return;
  timerSimpan = setTimeout(kerjakanSimpan, 2000);
  if (timerSimpan.unref) timerSimpan.unref();
}

function kerjakanSimpan() {
  timerSimpan = null;
  if (!kotor || !db || !dbPath) return;
  if (sedangTulis) {
    timerSimpan = setTimeout(kerjakanSimpan, 2000);
    if (timerSimpan.unref) timerSimpan.unref();
    return;
  }
  kotor = false;
  sedangTulis = true;
  let buffer;
  try {
    buffer = Buffer.from(db.export());
  } catch (e) {
    sedangTulis = false;
    console.error('[DB] Save error:', e.message);
    return;
  }
  const tmp = dbPath + '.tmp';
  fs.writeFile(tmp, buffer, (err) => {
    if (err) {
      sedangTulis = false;
      console.error('[DB] Save error:', err.message);
      return;
    }
    fs.rename(tmp, dbPath, (err2) => {
      sedangTulis = false;
      if (err2) console.error('[DB] Save error:', err2.message);
      if (kotor) saveDB();
    });
  });
}

function getDB() {
  return db;
}

// Pulihkan snapshot SQL.js utuh (skema, semua tabel, semua baris, indeks,
// trigger, kredensial API, token OAuth, pengaturan, dan relasi). Validasi
// snapshot sebelum mengganti koneksi aktif dan tulis ke disk secara atomik.
function restoreSnapshot(base64) {
  if (!SQLRuntime || !dbPath) throw new Error('Database belum siap dipulihkan');
  if (typeof base64 !== 'string' || base64.length < 16 || base64.length > 150 * 1024 * 1024) {
    throw new Error('Snapshot database tidak sah atau ukurannya melewati batas');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (!bytes.length || bytes.toString('base64').replace(/=+$/, '') !== base64.replace(/=+$/, '')) {
    throw new Error('Data snapshot rusak atau bukan Base64 yang sah');
  }
  let kandidat;
  try {
    kandidat = new SQLRuntime.Database(bytes);
    const cek = kandidat.exec("PRAGMA integrity_check");
    if (!cek?.[0]?.values?.some(row => String(row[0]).toLowerCase() === 'ok')) {
      throw new Error('Pemeriksaan integritas database gagal');
    }
    const tables = kandidat.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
    if (!tables?.[0]?.values?.length) throw new Error('Snapshot tidak berisi tabel aplikasi');
    const tmp = dbPath + '.restore.tmp';
    fs.writeFileSync(tmp, Buffer.from(kandidat.export()));
    fs.renameSync(tmp, dbPath);
    const lama = db;
    db = kandidat;
    kandidat = null;
    try { lama?.close(); } catch (_) {}
    return { tabel: tables[0].values.length };
  } catch (e) {
    try { fs.unlinkSync(dbPath + '.restore.tmp'); } catch (_) {}
    throw e;
  } finally {
    try { kandidat?.close(); } catch (_) {}
  }
}

// Salinan pengaman database aktif sebelum impor cadangan (ditimpa tiap impor).
function simpanSalinanSebelumImpor() {
  if (!db || !dbPath) return null;
  const tujuan = dbPath + '.sebelum-impor.bak';
  fs.writeFileSync(tujuan, Buffer.from(db.export()));
  return tujuan;
}

function addProcessLog() {
  // Log bukan setelan. Jangan tulis ke sqlite — tiap insert dulu
  // mengekspor ulang seluruh database. Jejak aplikasi ada di logbuf.
}

function addStreamLog() {
}

module.exports = { initDB, saveDB, getDB, restoreSnapshot, simpanSalinanSebelumImpor, addProcessLog, addStreamLog };
