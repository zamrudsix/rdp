const { spawn } = require('child_process');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');
const { getDB, saveDB, addProcessLog, addStreamLog } = require('./db');
const { encrypt, decrypt, getOAuth2Client, getYouTubeClient, createBroadcast, endBroadcast, setThumbnail, getStreamHealth } = require('./youtube');
const vertical = require('./vertical');

// Active streams: Map<streamId, StreamInfo>
const activeStreams = new Map();
// Active rotations: Map<rotationKey, RotationInfo>
const activeRotations = new Map();


// Jalur YouTube API utama wajib memakai rolling credential. Jika sebuah
// credential mendapat 403, jangan diam dan jangan langsung jatuh ke manual
// stream: tandai slot tersebut dan coba credential aktif berikutnya.
async function createBroadcastRolling(channelId, options) {
  const kredMod = require('./kredensial');
  return kredMod.denganRolling(channelId, async ({ accessToken, kred }) => {
    const { google } = require('./google-mini');
    const oauth = new google.auth.OAuth2(kred.clientId, kred.clientSecret, 'http://localhost');
    oauth.setCredentials({ access_token: accessToken });
    const youtube = google.youtube({ version: 'v3', auth: oauth });
    const result = await createBroadcast(youtube, options);
    // Jalur googleapis tidak lewat fetchYt, jadi kuotanya dicatat di sini
    // (insert broadcast + insert stream + bind = 3 x 50 unit).
    try {
      kredMod.catat(kred.id, 'liveBroadcasts.insert');
      kredMod.catat(kred.id, 'liveStreams.insert');
      kredMod.catat(kred.id, 'liveBroadcasts.bind');
    } catch (_) {}
    return { result, youtube, credentialId: kred.id };
  });
}

// FFmpeg path resolution
let ffmpegPath = 'ffmpeg';
let ffprobePath = 'ffprobe';

// ── JSON.parse yang tidak boleh menjatuhkan aplikasi ──────────────────
//  Kolom `tags` di database disimpan sebagai teks JSON. Kalau isinya rusak
//  (mis. pernah disunting manual, atau ditulis versi lama sebagai daftar
//  biasa "musik, live"), JSON.parse akan MELEMPAR dan seluruh daftar
//  antrian gagal dimuat. Helper ini mengembalikan nilai cadangan saja.
function parseJSONAman(teks, cadangan) {
  if (teks === null || teks === undefined || teks === '') return cadangan;
  if (Array.isArray(teks) || typeof teks === 'object') return teks;
  try {
    const h = JSON.parse(teks);
    return h === null || h === undefined ? cadangan : h;
  } catch (_) {
    // Cadangan terakhir: teks dipisah koma → tetap berguna sebagai daftar tag.
    if (typeof teks === 'string' && teks.includes(',')) {
      const pisah = teks.split(',').map(s => s.trim()).filter(Boolean);
      if (pisah.length) return pisah;
    }
    return cadangan;
  }
}

function setFFmpegPaths(appPath) {
  const isDev = process.argv.includes('--dev');
  const nama = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const namaProbe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';

  // Folder yang sama dengan file exe (mode portable / pola TernakYoutubeManagement).
  // User menaruh ffmpeg.exe & ffprobe.exe langsung di folder ini.
  const folderExe = process.env.PORTABLE_EXECUTABLE_DIR
    ? process.env.PORTABLE_EXECUTABLE_DIR
    : path.dirname(process.execPath || appPath);

  const kandidat = [
    // 1) langsung di folder exe — cara yang dipakai user
    path.join(folderExe, nama),
    // 2) di subfolder ffmpeg/ sebelah exe
    path.join(folderExe, 'ffmpeg', nama),
    // 3) dibundel bersama aplikasi
    path.join(process.resourcesPath || appPath, 'ffmpeg', nama),
    // 4) folder resources saat mode dev
    path.join(appPath, 'resources', 'ffmpeg', nama)
  ];

  // ── POIN 8 — "ada" harus berarti BENAR-BENAR BISA DIJALANKAN ────────
  //  Dulu hanya fs.existsSync(). Berkas .exe yang ada tapi rusak /
  //  terpotong antivirus / tanpa izin eksekusi tetap dipilih, lalu
  //  ffprobe gagal → berkas layak-copy ikut di-encode ulang (berat).
  const biner = require('./biner');
  let ketemu = null;
  let adaTapiMati = null;
  for (const k of kandidat) {
    if (!k) continue;
    try {
      if (!fs.existsSync(k)) continue;
      if (biner.bisaJalankan(k)) { ketemu = k; break; }
      adaTapiMati = adaTapiMati || k;
    } catch (_) {}
  }

  if (ketemu) {
    ffmpegPath = ketemu;
    const dir = path.dirname(ketemu);
    // ffprobe dicari di folder yang sama; kalau di situ tidak bisa jalan,
    // jatuh ke ffprobe sistem supaya pemeriksaan kelayakan copy tetap bisa.
    const probeDiSana = path.join(dir, namaProbe);
    if (biner.bisaJalankan(probeDiSana)) ffprobePath = probeDiSana;
    else {
      const sistemProbe = cariPerintah(namaProbe);
      ffprobePath = sistemProbe || probeDiSana || namaProbe;
      if (sistemProbe) console.log('[Queue] ffprobe di folder aplikasi tidak bisa dijalankan — memakai ffprobe sistem:', sistemProbe);
    }
    console.log('[Queue] Using FFmpeg:', ffmpegPath, '(' + biner.ringkas(ffmpegPath) + ')');
    console.log('[Queue] Using FFprobe:', ffprobePath, '(' + biner.ringkas(ffprobePath) + ')');
    if (adaTapiMati) console.log('[Queue] PERHATIAN: ' + adaTapiMati + ' ada tapi TIDAK BISA DIJALANKAN — berkas ini diabaikan.');
  } else {
    // Tidak ada di folder aplikasi → pakai FFmpeg sistem bila tersedia
    const sistem = cariPerintah(nama);
    const sistemProbe = cariPerintah(namaProbe);

    ffmpegPath = sistem || 'ffmpeg';
    ffprobePath = sistemProbe || namaProbe;

    if (sistem) {
      console.log('[Queue] FFmpeg tidak ada di folder aplikasi — memakai FFmpeg sistem:', sistem);
    } else {
      console.log('[Queue] FFmpeg TIDAK DITEMUKAN.');
      console.log('[Queue] Letakkan ' + nama + ' dan ' + namaProbe + ' di folder: ' + folderExe);
      if (adaTapiMati) console.log('[Queue] Catatan: ' + adaTapiMati + ' ADA tapi TIDAK BISA DIJALANKAN — ganti dengan berkas FFmpeg yang benar.');
    }
  }
}

// Cari biner di PATH tanpa memanggil shell; hasilnya diverifikasi bisa jalan.
function cariPerintah(nama) {
  const biner = require('./biner');
  const folder = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const f of folder) {
    const k = path.join(f, nama);
    try {
      if (fs.existsSync(k) && biner.bisaJalankan(k)) return k;
    } catch (_) {}
  }
  return null;
}

function getFFmpegPath() { return ffmpegPath; }
function getFFprobePath() { return ffprobePath; }

// Spintax parser
//  Memakai modul bersama src/main/spintax.js supaya judul/deskripsi/tags
//  di "add item" dan di live streaming memakai aturan yang sama persis
//  (mendukung blok bersarang {a|{b|c}} dan escape \{literal\}).
function parseSpintax(text) {
  return require('./spintax').susun(text);
}

// Get channel rotation keys
function getChannelRotationKeys(channelId) {
  const keys = [];
  activeRotations.forEach((info, key) => {
    if (info.channelId === channelId && !info.isStaggerPlaceholder) keys.push(key);
  });
  return keys;
}

// Load channel tokens from DB
function loadChannelTokens(channelId) {
  const db = getDB();
  try {
    // PENTING: baca token berdasarkan NAMA kolom, bukan posisi.
    // Dulu memakai indeks tetap (row[2]=access_token dst). Itu hanya benar
    // pada skema lama; begitu tabel oauth_tokens punya kolom
    // youtube_channel_id & youtube_channel_name di depan (lihat
    // src/inti/db.js), row[2] menjadi ID channel YouTube dan row[3] nama
    // channel — sehingga klien YouTube menerima "access token" palsu dan
    // siaran/unggah gagal. Cara baca di sini sama dengan src/inti/token.js.
    const result = db.exec('SELECT * FROM oauth_tokens WHERE channel_id = ? ORDER BY id DESC LIMIT 1', [channelId]);
    if (result[0] && result[0].values.length > 0) {
      const baris = result[0].values[0];
      const o = {};
      result[0].columns.forEach((c, i) => { o[c] = baris[i]; });
      const access = o.access_token || '';
      const refresh = o.refresh_token || '';
      // Tanpa access token, jangan mengaku punya token sama sekali.
      if (!access && !refresh) return null;
      return {
        access_token: access,
        refresh_token: refresh,
        expiry_date: Number(o.expiry_date) || 0,
        scope: o.scope || ''
      };
    }
  } catch {}
  return null;
}

// Save channel tokens to DB
function saveChannelTokens(channelId, tokens, youtubeChannelId, youtubeChannelName, credentialId) {
  const db = getDB();
  try {
    // PENTING: jangan hapus-lalu-insert. Google TIDAK mengirim refresh_token
    // saat pembaruan token, jadi pola lama (DELETE + INSERT) menimpa refresh
    // token dengan string kosong → user terpaksa login ulang terus.
    // Di sini refresh token lama dipertahankan (lihat main/token.js).
    const tokenMod = require('./token');
    // PENTING: cari token secara KETAT berdasarkan credential yang sedang
    // dipakai. Jangan sampai login credential B meng-update token credential A.
    const lama = tokenMod.bacaToken(channelId, credentialId, true);
    const refreshBaru = tokens.refresh_token || (lama && lama.refresh_token) || '';

    if (lama) {
      db.run(`UPDATE oauth_tokens SET access_token = ?, refresh_token = ?, expiry_date = ?,
              youtube_channel_id = COALESCE(NULLIF(?, ''), youtube_channel_id),
              youtube_channel_name = COALESCE(NULLIF(?, ''), youtube_channel_name),
              scope = COALESCE(NULLIF(?, ''), scope),
              updated_at = datetime('now')
              WHERE id = ?`,
        [tokens.access_token || '', refreshBaru, tokens.expiry_date || 0,
          youtubeChannelId || '', youtubeChannelName || '', tokens.scope || '',
          lama.id]);
      // Catat kapan refresh token pertama kali diterbitkan (batas 7 hari
      // untuk aplikasi Google Cloud berstatus "Testing")
      if (tokens.refresh_token && !lama.refresh_diterbitkan) {
        db.run("UPDATE oauth_tokens SET refresh_diterbitkan = ? WHERE channel_id = ?",
          [new Date().toISOString(), channelId]);
      }
    } else {
      db.run(`INSERT INTO oauth_tokens (channel_id, youtube_channel_id, youtube_channel_name, access_token, refresh_token, expiry_date, scope, refresh_diterbitkan, credential_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [channelId, youtubeChannelId || '', youtubeChannelName || '', tokens.access_token || '',
          refreshBaru, tokens.expiry_date || 0, tokens.scope || '',
          tokens.refresh_token ? new Date().toISOString() : '', credentialId || '']);
    }
    saveDB();
  } catch (e) {
    console.error('[Queue] Token save error:', e.message);
  }
}

// Load channel from DB
/**
 * Ubah satu baris `channels` menjadi objek.
 *
 * AKAR BUG (kelas yang sama dengan `profil_slug` vs `profile_slug`):
 *  fungsi ini dulu memetakan kolom **berdasarkan posisi** (`row[6]` dst).
 *  Setiap kali skema bertambah kolom, nama kolom baru (profile_slug,
 *  user_agent, user_agent_kode, credential_id) tidak ikut terbaca — jadi
 *  route & UI melihat `undefined` walau datanya ADA di database.
 *  Sekarang dipetakan **berdasarkan nama kolom** (`result.columns`), lalu
 *  disajikan dalam dua gaya penamaan (snake_case + camelCase) supaya UI
 *  dan backend tidak pernah lagi beda nama kunci.
 */
function barisKeChannel(kol, row) {
  const o = {};
  kol.forEach((k, i) => { o[k] = row[i]; });
  return {
    // ── Kolom asli apa adanya ──────────────────────────────────────
    ...o,
    // ── Alias gaya lama (dipakai queue.js / live.js / route lain) ──
    rtmpUrl: o.rtmp_url || '',
    streamKey: o.stream_key || '',
    youtubeClientId: o.youtube_client_id || '',
    youtubeChannelId: o.youtube_channel_id || '',
    youtubeChannelName: o.youtube_channel_name || '',
    subscriberCount: o.subscriber_count || 0,
    videoCount: o.video_count || 0,
    profileSlug: o.profile_slug || '',
    userAgent: o.user_agent || '',
    userAgentKode: o.user_agent_kode || '',
    credentialId: o.credential_id || ''
  };
}

function loadChannel(channelId) {
  const db = getDB();
  try {
    const result = db.exec('SELECT * FROM channels WHERE id = ?', [channelId]);
    if (result[0] && result[0].values.length > 0) {
      const ch = barisKeChannel(result[0].columns, result[0].values[0]);
      // Client Secret tetap terenkripsi di sini (startStream yang mendekripsi).
      // Route HTTP WAJIB membungkusnya dengan tanpaRahasia() sebelum dikirim.
      ch.youtubeClientSecret = ch.youtube_client_secret || '';
      return ch;
    }
  } catch {}
  return null;
}

// Load all channels
function loadAllChannels() {
  const db = getDB();
  try {
    const result = db.exec('SELECT * FROM channels ORDER BY created_at DESC');
    if (!result[0]) return [];
    return result[0].values.map(row => {
      const ch = barisKeChannel(result[0].columns, row);
      // Secret di-mask: fungsi ini dipakai route HTTP (GET /channels).
      ch.youtubeClientSecret = ch.youtube_client_secret ? '***' : '';
      return ch;
    });
  } catch {}
  return [];
}

// Start a single stream (manual or from queue)
async function startStream(channelId, videoFile, options = {}) {
  const channel = loadChannel(channelId);
  if (!channel) throw new Error('Channel not found');

  const videoPath = videoFile;
  if (!fs.existsSync(videoPath)) throw new Error('Video file not found: ' + videoPath);

  const streamId = uuidv4().slice(0, 8);
  // Mode VERTIKAL (9:16 / layar HP): video dikonversi ke portrait oleh FFmpeg.
  // Aktif bila options.vertical === true, atau resolution yang dipilih portrait.
  const isVerticalStream = options.vertical === true || vertical.isVerticalSize(options.resolution);
  let rtmpUrl, streamKey, broadcastId, youTubeStreamId, autoBroadcast = false;

  // Create YouTube broadcast if channel has OAuth
  const clientId = channel.youtubeClientId;
  const clientSecret = channel.youtubeClientSecret ? decrypt(channel.youtubeClientSecret) : null;
  const tokens = loadChannelTokens(channelId);
  const adaKredensialRolling = (() => {
    try { return require('./kredensial').daftarKandidatRolling(channelId).length > 0; }
    catch (_) { return false; }
  })();

  if ((clientId && clientSecret && tokens) || adaKredensialRolling) {
    try {
      const title = parseSpintax(options.title) || path.basename(videoFile, path.extname(videoFile));
      const description = parseSpintax(options.description) || '';
      const privacy = options.privacy || 'unlisted';
      const rawTags = Array.isArray(options.tags) ? options.tags : (options.tags ? String(options.tags).split(',').map(t => t.trim()) : []);
      const tags = rawTags.map(t => parseSpintax(t));
      const categoryId = options.categoryId || '10';

      const rolled = await createBroadcastRolling(channelId, { title, description, privacy, categoryId, tags, monetization: options.monetization, vertical: isVerticalStream });
      const result = rolled.result;
      rtmpUrl = result.rtmpUrl;
      streamKey = result.streamKey;
      broadcastId = result.broadcastId;
      youTubeStreamId = result.streamId;
      autoBroadcast = true;

      if (options.thumbnailUrl && broadcastId) {
        await setThumbnail(rolled.youtube, broadcastId, options.thumbnailUrl);
      }

      addProcessLog('info', 'YouTube', `Broadcast created: ${broadcastId} for "${title}"`);
    } catch (e) {
      addProcessLog('error', 'YouTube', `Broadcast creation failed: ${e.message}`);
      if (channel.rtmpUrl && channel.streamKey) {
        rtmpUrl = channel.rtmpUrl;
        streamKey = channel.streamKey;
      } else {
        throw new Error('YouTube API error and no manual stream key: ' + e.message);
      }
    }
  } else {
    if (!channel.rtmpUrl || !channel.streamKey) {
      throw new Error('No YouTube credentials or manual stream key configured');
    }
    rtmpUrl = channel.rtmpUrl;
    streamKey = channel.streamKey;
  }

  const fullRtmpUrl = (rtmpUrl || '').replace(/\/$/, '') + '/' + streamKey;

  // Build FFmpeg args
  const argHead = [
    '-nostdin', '-loglevel', 'warning', '-stats',
    '-re',
    '-fflags', '+genpts+igndts+discardcorrupt',
    '-avoid_negative_ts', 'make_zero',
    '-stream_loop', options.loop !== false ? '-1' : '0',
    '-i', videoPath
  ];
  const argTail = ['-f', 'flv', '-flvflags', 'no_duration_filesize', fullRtmpUrl];

  // LIVE = COPY (tanpa encode ulang) -> ringan.
  //  Video sudah disiapkan user (9:16 atau 16:9), jadi resolusi/aspek
  //  TIDAK diubah dan TIDAK ada efek/gaya isi layar.
  const verticalPlan = isVerticalStream ? vertical.buildVerticalArgs(options) : null;

  const args = verticalPlan
    ? [...argHead, ...verticalPlan.args, ...argTail]
    : [
        ...argHead,
        '-c:v', 'copy',
        '-c:a', 'aac',
        '-b:a', options.audioBitrate || '128k',
        '-ar', '44100',
        '-ac', '2',
        ...argTail
      ];

  if (verticalPlan) {
    addProcessLog('info', 'Vertical', verticalPlan.reencode
      ? `Mode vertikal (cadangan): ${verticalPlan.size} (${verticalPlan.style}) - di-encode ulang`
      : 'Mode vertikal: copy — video disalurkan apa adanya (tanpa encode ulang)');
  }

  addProcessLog('info', 'Stream', `Starting stream for ${channel.name}: ${path.basename(videoFile)}`);
  addStreamLog(channelId, channel.name, streamId, 'start', `Stream started: ${path.basename(videoFile)}`, broadcastId || '');

  const ffmpeg = spawn(ffmpegPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });

  const streamInfo = {
    id: streamId, channelId, channelName: channel.name,
    videoFile: path.basename(videoFile), videoTitle: options.title || '',
    title: options.title || '', description: options.description || '',
    status: 'connecting', startTime: Date.now(),
    process: ffmpeg, fps: 0, bitrate: '0 kb/s', speed: '0x', error: null,
    broadcastId, youTubeStreamId, autoBroadcast,
    videoBitrate: options.videoBitrate || '2500k',
    audioBitrate: options.audioBitrate || '128k',
    resolution: verticalPlan ? verticalPlan.size : (options.resolution || '1920x1080'),
    vertical: !!verticalPlan,
    verticalStyle: verticalPlan ? verticalPlan.style : null,
    monetization: options.monetization ? 1 : 0,
    autoReconnect: true, reconnectCount: 0, maxReconnects: 50,
    // Health tracking
    droppedFrames: 0, totalFrames: 0, bufferHealth: 100,
    networkErrors: 0, lastHealthCheck: Date.now()
  };

  activeStreams.set(streamId, streamInfo);

  // Save to DB
  const db = getDB();
  db.run(`INSERT OR REPLACE INTO live_streams (id, channel_id, channel_name, video_file, video_title, title, description, status, broadcast_id, youtube_stream_id, auto_broadcast, video_bitrate, audio_bitrate, resolution, monetization, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'connecting', ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    [streamId, channelId, channel.name, path.basename(videoFile), options.title || '', options.title || '', options.description || '', broadcastId || '', youTubeStreamId || '', autoBroadcast ? 1 : 0, options.videoBitrate || '2500k', options.audioBitrate || '128k', verticalPlan ? verticalPlan.size : (options.resolution || '1920x1080'), options.monetization ? 1 : 0]);
  saveDB();

  let stderr = '';
  ffmpeg.stderr.on('data', (data) => {
    const line = data.toString();
    stderr += line;
    const fpsMatch = line.match(/fps=\s*(\d+)/);
    const bitrateMatch = line.match(/bitrate=\s*([^\s]+)/);
    const speedMatch = line.match(/speed=\s*([0-9.]+)x/);
    const frameMatch = line.match(/frame=\s*(\d+)/);
    const dropMatch = line.match(/dup=(\d+)\s+drop=(\d+)/);

    if (fpsMatch) streamInfo.fps = parseInt(fpsMatch[1]);
    if (bitrateMatch) streamInfo.bitrate = bitrateMatch[1];
    if (speedMatch) streamInfo.speed = speedMatch[1] + 'x';
    if (frameMatch) streamInfo.totalFrames = parseInt(frameMatch[1]);
    if (dropMatch) streamInfo.droppedFrames = parseInt(dropMatch[2]);

    if (line.includes('Opening') && line.includes('rtmp')) {
      streamInfo.status = 'live';
      streamInfo.bufferHealth = 100;
      addProcessLog('info', 'FFmpeg', `RTMP connected: ${channel.name}`);
    }
    if (line.includes('Stream #') && line.includes('Video:')) {
      streamInfo.status = 'live';
    }
    // Track network errors
    if (line.includes('Error') || line.includes('error') || line.includes('Connection')) {
      streamInfo.networkErrors++;
    }
  });

  ffmpeg.on('close', (code) => {
    if (streamInfo.status === 'stopping') {
      streamInfo.status = 'stopped';
      return;
    }
    if (code !== 0 && streamInfo.autoReconnect && streamInfo.reconnectCount < streamInfo.maxReconnects) {
      streamInfo.reconnectCount++;
      const backoff = Math.min(5000 * Math.pow(2, streamInfo.reconnectCount - 1), 300000);
      streamInfo.status = 'restarting';
      streamInfo.error = stderr.slice(-500);
      addStreamLog(channelId, channel.name, streamId, 'restart', `Restart #${streamInfo.reconnectCount} in ${backoff/1000}s`);

      setTimeout(() => {
        if (!streamInfo.autoReconnect) return;
        const ffmpeg2 = spawn(ffmpegPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
        streamInfo.process = ffmpeg2;
        streamInfo.status = 'connecting';
        ffmpeg2.stderr.on('data', (data) => {
          const line = data.toString();
          const fpsM = line.match(/fps=\s*(\d+)/);
          const bitM = line.match(/bitrate=\s*([\d.]+\w+)/);
          const spdM = line.match(/speed=\s*([\d.]+x)/);
          if (fpsM) streamInfo.fps = parseInt(fpsM[1]);
          if (bitM) streamInfo.bitrate = bitM[1];
          if (spdM) streamInfo.speed = spdM[1];
          if (line.includes('Opening') && line.includes('rtmp')) {
            streamInfo.status = 'live';
            streamInfo.reconnectCount = 0;
          }
        });
        ffmpeg2.on('close', (code2) => {
          if (code2 !== 0 && streamInfo.autoReconnect && streamInfo.reconnectCount < streamInfo.maxReconnects) {
            streamInfo.reconnectCount++;
          } else {
            streamInfo.status = code2 === 0 ? 'stopped' : 'error';
            streamInfo.autoReconnect = false;
          }
        });
      }, backoff);
    } else {
      streamInfo.status = code === 0 ? 'stopped' : 'error';
      streamInfo.autoReconnect = false;
      if (code !== 0) streamInfo.error = 'Max restarts reached';
    }
  });

  ffmpeg.on('error', (err) => {
    streamInfo.status = 'error';
    streamInfo.error = err.message;
  });

  setTimeout(() => {
    if (streamInfo.status === 'connecting') streamInfo.status = 'live';
  }, 8000);

  return {
    streamId, channel: channel.name, video: path.basename(videoFile),
    status: 'connecting', broadcastId, youTubeStreamId, autoBroadcast
  };
}

// Stop a stream
async function stopStream(streamId) {
  const stream = activeStreams.get(streamId);
  if (!stream) throw new Error('Stream not found');

  stream.autoReconnect = false;
  stream.status = 'stopping';

  if (stream.process && !stream.process.killed) {
    stream.process.stdin.write('q');
    setTimeout(() => {
      if (stream.process && !stream.process.killed) stream.process.kill('SIGKILL');
    }, 3000);
  }

  // End YouTube broadcast
  if (stream.broadcastId && stream.autoBroadcast) {
    const channel = loadChannel(stream.channelId);
    if (channel) {
      try {
        const clientId = channel.youtubeClientId;
        const clientSecret = decrypt(channel.youtubeClientSecret);
        const tokens = loadChannelTokens(stream.channelId);
        if (clientId && clientSecret && tokens) {
          const { youtube } = await getYouTubeClient(clientId, clientSecret, tokens);
          await endBroadcast(youtube, stream.broadcastId);
        }
      } catch (e) {
        console.error('[Queue] Broadcast end error:', e.message);
      }
    }
  }

  // Update DB
  const db = getDB();
  db.run("UPDATE live_streams SET status = 'stopped', stopped_at = datetime('now') WHERE id = ?", [streamId]);
  saveDB();

  addStreamLog(stream.channelId, stream.channelName, streamId, 'stop', 'Stream stopped');
  return { success: true };
}

// Get all active streams with health data
function getActiveStreams() {
  const streams = [];
  activeStreams.forEach((s, id) => {
    // Calculate health score
    const uptime = Math.round((Date.now() - s.startTime) / 1000);
    let healthScore = 100;
    if (s.droppedFrames > 0 && s.totalFrames > 0) {
      const dropRate = s.droppedFrames / s.totalFrames;
      healthScore -= Math.min(30, dropRate * 1000);
    }
    if (s.networkErrors > 0) healthScore -= Math.min(30, s.networkErrors * 5);
    if (s.status === 'error') healthScore = 0;
    if (s.status === 'restarting') healthScore = Math.max(20, healthScore - 50);
    if (s.status === 'connecting') healthScore = Math.max(50, healthScore - 20);
    healthScore = Math.max(0, Math.min(100, Math.round(healthScore)));

    streams.push({
      id, channelId: s.channelId, channelName: s.channelName,
      videoFile: s.videoFile, videoTitle: s.videoTitle,
      title: s.title, status: s.status,
      uptime, fps: s.fps, bitrate: s.bitrate, speed: s.speed,
      error: s.error, broadcastId: s.broadcastId,
      youTubeStreamId: s.youTubeStreamId, autoBroadcast: s.autoBroadcast,
      videoBitrate: s.videoBitrate, audioBitrate: s.audioBitrate, resolution: s.resolution,
      monetization: s.monetization,
      // Health metrics
      droppedFrames: s.droppedFrames || 0,
      totalFrames: s.totalFrames || 0,
      bufferHealth: s.bufferHealth || 100,
      networkErrors: s.networkErrors || 0,
      healthScore
    });
  });
  return streams;
}

// Start queue rotation for a channel
async function startQueueRotation(channelId) {
  const db = getDB();
  const configResult = db.exec('SELECT * FROM queue_config WHERE channel_id = ?', [channelId]);
  const itemsResult = db.exec('SELECT * FROM queue_items WHERE channel_id = ? ORDER BY item_order', [channelId]);

  if (!itemsResult[0] || itemsResult[0].values.length === 0) {
    throw new Error('No items in queue');
  }

  const channel = loadChannel(channelId);
  if (!channel) throw new Error('Channel not found');

  const gapMs = configResult[0] ? configResult[0].values[0][1] : 3600000;
  const res0 = itemsResult[0];
  const items = res0 ? res0.values.map(row => ({
    id: colVal(res0, row, 'id'),
    channelId: colVal(res0, row, 'channel_id'),
    videoFile: colVal(res0, row, 'video_file'),
    title: colVal(res0, row, 'title', ''),
    description: colVal(res0, row, 'description', ''),
    thumbnailUrl: colVal(res0, row, 'thumbnail_url', ''),
    tags: parseJSONAman(colVal(res0, row, 'tags', '[]'), []),
    streamKey: colVal(res0, row, 'stream_key', ''),
    duration: colVal(res0, row, 'duration', 43200000),
    privacy: colVal(res0, row, 'privacy', 'unlisted'),
    categoryId: colVal(res0, row, 'category_id', '10'),
    monetization: colVal(res0, row, 'monetization', 0) || 0,
    vertical: !!colVal(res0, row, 'vertical', 0),
    verticalStyle: colVal(res0, row, 'vertical_style', 'blur'),
    resolution: colVal(res0, row, 'resolution', '1920x1080')
  })) : [];

  // Stop existing rotations
  await stopQueueRotation(channelId);

  // Mark queue as active
  db.run('UPDATE queue_config SET active = 1 WHERE channel_id = ?', [channelId]);
  saveDB();

  addProcessLog('info', 'Queue', `Starting rotation for ${channel.name}: ${items.length} items, ${Math.round(gapMs/60000)}min stagger`);

  // Schedule each item with staggered start
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const delay = i * gapMs;

    if (delay === 0) {
      startQueueItem(channelId, item, 0).catch(e => {
        addProcessLog('error', 'Queue', `Error starting item: ${e.message}`);
      });
    } else {
      addProcessLog('info', 'Queue', `Scheduling item ${i + 1}/${items.length} in ${Math.round(delay/60000)}min`);
      const timer = setTimeout(() => {
        const dbNow = getDB();
        const cfg = dbNow.exec('SELECT active FROM queue_config WHERE channel_id = ?', [channelId]);
        if (cfg[0] && cfg[0].values[0] && cfg[0].values[0][0]) {
          startQueueItem(channelId, item, 0).catch(e => {
            addProcessLog('error', 'Queue', `Error starting scheduled item: ${e.message}`);
          });
        }
      }, delay);

      activeRotations.set(`${channelId}_stagger_${i}`, {
        channelId, itemId: item.id, status: 'scheduled',
        staggerTimer: timer, isStaggerPlaceholder: true
      });
    }
  }
}

// Start a single queue item
async function startQueueItem(channelId, item, cycleCount) {
  const channel = loadChannel(channelId);
  if (!channel) return;

  const rotationKey = `${channelId}_${item.id}`;

  // Clean up existing
  const existing = activeRotations.get(rotationKey);
  if (existing) {
    if (existing.durationTimer) clearTimeout(existing.durationTimer);
    if (existing.process && !existing.process.killed) existing.process.kill('SIGKILL');
    if (existing.streamId) activeStreams.delete(existing.streamId);
  }

  const videoPath = item.videoFile;
  if (!fs.existsSync(videoPath)) {
    addProcessLog('error', 'Queue', `Video not found: ${videoPath}`);
    return;
  }

  addProcessLog('info', 'Queue', `${cycleCount > 0 ? 'Restart' : 'Starting'} item: "${item.title || path.basename(item.videoFile)}" on ${channel.name}`);

  // Mode vertikal (9:16) untuk item antrian ini
  const isVerticalItem = item.vertical === true || vertical.isVerticalSize(item.resolution);
  let rtmpUrl, streamKey, broadcastId, youTubeStreamId, autoBroadcast = false;

  // Create YouTube broadcast
  const clientId = channel.youtubeClientId;
  const clientSecret = channel.youtubeClientSecret ? decrypt(channel.youtubeClientSecret) : null;
  const tokens = loadChannelTokens(channelId);
  const adaKredensialRolling = (() => {
    try { return require('./kredensial').daftarKandidatRolling(channelId).length > 0; }
    catch (_) { return false; }
  })();

  if ((clientId && clientSecret && tokens) || adaKredensialRolling) {
    try {
      const title = parseSpintax(item.title) || path.basename(item.videoFile, path.extname(item.videoFile));
      const description = parseSpintax(item.description) || '';
      const tags = (item.tags || []).map(t => parseSpintax(t));

      const rolled = await createBroadcastRolling(channelId, {
        title, description, privacy: item.privacy || 'unlisted',
        categoryId: item.categoryId || '10', tags,
        monetization: item.monetization,
        vertical: isVerticalItem
      });
      const result = rolled.result;
      rtmpUrl = result.rtmpUrl;
      streamKey = result.streamKey;
      broadcastId = result.broadcastId;
      youTubeStreamId = result.streamId;
      autoBroadcast = true;

      if (item.thumbnailUrl && broadcastId) {
        await setThumbnail(rolled.youtube, broadcastId, item.thumbnailUrl);
      }

      addProcessLog('info', 'Queue', `Broadcast created: ${broadcastId} for "${title}"`);
    } catch (e) {
      addProcessLog('error', 'Queue', `YouTube API error: ${e.message}`);
      if (item.streamKey) {
        rtmpUrl = channel.rtmpUrl || 'rtmp://a.rtmp.youtube.com/live2';
        streamKey = item.streamKey;
      } else if (channel.streamKey) {
        rtmpUrl = channel.rtmpUrl;
        streamKey = channel.streamKey;
      } else { return; }
    }
  } else {
    if (item.streamKey) {
      rtmpUrl = channel.rtmpUrl || 'rtmp://a.rtmp.youtube.com/live2';
      streamKey = item.streamKey;
    } else if (channel.streamKey) {
      rtmpUrl = channel.rtmpUrl;
      streamKey = channel.streamKey;
    } else { return; }
  }

  const fullRtmpUrl = (rtmpUrl || '').replace(/\/$/, '') + '/' + streamKey;
  const streamId = uuidv4().slice(0, 8);

  // LIVE = COPY: video disalurkan apa adanya (resolusi/aspek tidak diubah).
  const itemVerticalPlan = isVerticalItem ? vertical.buildVerticalArgs({
    verticalStyle: item.verticalStyle || 'blur',
    resolution: item.resolution || '1080x1920',
    videoBitrate: item.videoBitrate || '2500k',
    audioBitrate: item.audioBitrate || '128k'
  }) : null;

  const args = itemVerticalPlan
    ? [
        '-nostdin', '-loglevel', 'warning', '-stats', '-re',
        '-fflags', '+genpts+igndts+discardcorrupt',
        '-avoid_negative_ts', 'make_zero',
        '-stream_loop', '-1',
        '-i', videoPath,
        ...itemVerticalPlan.args,
        '-f', 'flv', '-flvflags', 'no_duration_filesize',
        fullRtmpUrl
      ]
    : [
        '-nostdin', '-loglevel', 'warning', '-stats', '-re',
        '-fflags', '+genpts+igndts+discardcorrupt',
        '-avoid_negative_ts', 'make_zero',
        '-stream_loop', '-1',
        '-i', videoPath,
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
        '-ar', '44100', '-ac', '2',
        '-f', 'flv', '-flvflags', 'no_duration_filesize',
        fullRtmpUrl
      ];

  if (itemVerticalPlan) {
    addProcessLog('info', 'Vertical', `Antrian mode vertikal: ${itemVerticalPlan.size} (${itemVerticalPlan.style})`);
  }

  const ffmpeg = spawn(ffmpegPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  const duration = item.duration || 43200000;

  const rotationInfo = {
    streamId, channelId, channelName: channel.name,
    itemId: item.id, broadcastId, youTubeStreamId, autoBroadcast,
    process: ffmpeg, startedAt: Date.now(), duration,
    status: 'connecting', fps: 0, bitrate: '0 kb/s', speed: '0x',
    cycleCount, stopping: false, durationTimer: null,
    monetization: item.monetization || 0,
    // Health tracking
    droppedFrames: 0, totalFrames: 0, networkErrors: 0
  };

  activeRotations.set(rotationKey, rotationInfo);
  activeStreams.set(streamId, {
    id: streamId, channelId, channelName: channel.name,
    videoFile: path.basename(item.videoFile), videoTitle: item.title || '',
    title: item.title || '', status: 'connecting', startTime: Date.now(),
    process: ffmpeg, fps: 0, bitrate: '0 kb/s', speed: '0x', error: null,
    broadcastId, youTubeStreamId, autoBroadcast,
    autoReconnect: false, queueManaged: true, queueItemRotationKey: rotationKey,
    monetization: item.monetization || 0,
    droppedFrames: 0, totalFrames: 0, bufferHealth: 100, networkErrors: 0
  });

  ffmpeg.stderr.on('data', (data) => {
    const line = data.toString();
    const fpsMatch = line.match(/fps=\s*(\d+)/);
    const bitrateMatch = line.match(/bitrate=\s*([^\s]+)/);
    const speedMatch = line.match(/speed=\s*([0-9.]+)x/);
    const frameMatch = line.match(/frame=\s*(\d+)/);
    const dropMatch = line.match(/dup=(\d+)\s+drop=(\d+)/);

    if (fpsMatch) rotationInfo.fps = parseInt(fpsMatch[1]);
    if (bitrateMatch) rotationInfo.bitrate = bitrateMatch[1];
    if (speedMatch) rotationInfo.speed = speedMatch[1] + 'x';
    if (frameMatch) rotationInfo.totalFrames = parseInt(frameMatch[1]);
    if (dropMatch) rotationInfo.droppedFrames = parseInt(dropMatch[2]);

    if ((line.includes('Opening') && line.includes('rtmp')) || (bitrateMatch && rotationInfo.status === 'connecting')) {
      rotationInfo.status = 'live';
      const si = activeStreams.get(streamId);
      if (si) { si.status = 'live'; si.fps = rotationInfo.fps; si.bitrate = rotationInfo.bitrate; si.speed = rotationInfo.speed; }
    }
    if (line.includes('Error') || line.includes('error')) {
      rotationInfo.networkErrors++;
      const si = activeStreams.get(streamId);
      if (si) si.networkErrors = rotationInfo.networkErrors;
    }
  });

  ffmpeg.on('close', (code) => {
    if (rotationInfo.stopping) return;
    rotationInfo.status = code === 0 ? 'stopped' : 'error';
    const si = activeStreams.get(streamId);
    if (si) si.status = rotationInfo.status;

    // Check if rotation still active - restart
    const dbNow = getDB();
    const cfg = dbNow.exec('SELECT active FROM queue_config WHERE channel_id = ?', [channelId]);
    if (cfg[0] && cfg[0].values[0] && cfg[0].values[0][0] && !rotationInfo.stopping) {
      activeStreams.delete(streamId);
      startQueueItem(channelId, item, cycleCount).catch(e => {
        addProcessLog('error', 'Queue', `Restart error: ${e.message}`);
      });
    }
  });

  setTimeout(() => {
    if (rotationInfo.status === 'connecting') rotationInfo.status = 'live';
  }, 8000);

  // Duration timer - restart with new broadcast when expired
  rotationInfo.durationTimer = setTimeout(async () => {
    if (rotationInfo.stopping) return;
    addProcessLog('info', 'Queue', `Duration reached for "${item.title || path.basename(item.videoFile)}" on ${channel.name} (cycle ${cycleCount})`);
    rotationInfo.stopping = true;

    // End current broadcast
    if (broadcastId && autoBroadcast) {
      try {
        const { youtube } = await getYouTubeClient(clientId, clientSecret, tokens);
        await endBroadcast(youtube, broadcastId);
      } catch (e) { /* silent */ }
    }

    // Stop FFmpeg
    if (ffmpeg && !ffmpeg.killed) {
      ffmpeg.stdin.write('q');
      setTimeout(() => {
        if (ffmpeg && !ffmpeg.killed) ffmpeg.kill('SIGKILL');
      }, 5000);
    }

    activeStreams.delete(streamId);
    activeRotations.delete(rotationKey);

    // Restart with new broadcast (next cycle)
    setTimeout(() => {
      const dbCheck = getDB();
      const cfgCheck = dbCheck.exec('SELECT active FROM queue_config WHERE channel_id = ?', [channelId]);
      if (cfgCheck[0] && cfgCheck[0].values[0] && cfgCheck[0].values[0][0]) {
        startQueueItem(channelId, item, cycleCount + 1).catch(e => {
          addProcessLog('error', 'Queue', `Cycle restart error: ${e.message}`);
        });
      }
    }, 2000);
  }, duration);
}

// Stop queue rotation for a channel
async function stopQueueRotation(channelId) {
  const db = getDB();
  db.run('UPDATE queue_config SET active = 0 WHERE channel_id = ?', [channelId]);
  saveDB();

  // Stop all rotations for this channel
  const toDelete = [];
  activeRotations.forEach((info, key) => {
    if (info.channelId === channelId) {
      if (info.staggerTimer) clearTimeout(info.staggerTimer);
      if (info.durationTimer) clearTimeout(info.durationTimer);
      if (info.process && !info.process.killed) info.process.kill('SIGKILL');
      if (info.streamId) activeStreams.delete(info.streamId);
      toDelete.push(key);
    }
  });
  toDelete.forEach(k => activeRotations.delete(k));

  addProcessLog('info', 'Queue', `Stopped rotation for channel ${channelId}`);
}

// Get queue status for a channel
// Ambil nilai kolom berdasarkan NAMA, bukan posisi.
// Penting: kolom 'vertical'/'vertical_style'/'resolution' bisa berada di
// posisi berbeda antara DB baru (CREATE TABLE) dan DB lama (ALTER TABLE),
// jadi membaca dengan indeks angka akan salah.
function colIdx(result, name) {
  if (!result || !result.columns) return -1;
  return result.columns.indexOf(name);
}
function colVal(result, row, name, fallback) {
  const i = colIdx(result, name);
  if (i < 0 || row[i] === undefined || row[i] === null) return fallback;
  return row[i];
}

function getQueueStatus(channelId) {
  const db = getDB();
  const configResult = db.exec('SELECT * FROM queue_config WHERE channel_id = ?', [channelId]);
  const itemsResult = db.exec('SELECT * FROM queue_items WHERE channel_id = ? ORDER BY item_order', [channelId]);

  const config = configResult[0] ? {
    gapDuration: configResult[0].values[0][1],
    active: !!configResult[0].values[0][2]
  } : { gapDuration: 3600000, active: false };

  const res0 = itemsResult[0];
  const items = res0 ? res0.values.map(row => ({
    id: colVal(res0, row, 'id'),
    videoFile: colVal(res0, row, 'video_file'),
    title: colVal(res0, row, 'title', ''),
    description: colVal(res0, row, 'description', ''),
    thumbnailUrl: colVal(res0, row, 'thumbnail_url', ''),
    tags: parseJSONAman(colVal(res0, row, 'tags', '[]'), []),
    streamKey: colVal(res0, row, 'stream_key', ''),
    duration: colVal(res0, row, 'duration', 43200000),
    privacy: colVal(res0, row, 'privacy', 'unlisted'),
    categoryId: colVal(res0, row, 'category_id', '10'),
    monetization: colVal(res0, row, 'monetization', 0) || 0,
    vertical: !!colVal(res0, row, 'vertical', 0),
    verticalStyle: colVal(res0, row, 'vertical_style', 'blur'),
    resolution: colVal(res0, row, 'resolution', '1920x1080')
  })) : [];

  // Get rotation statuses
  const itemStatuses = {};
  activeRotations.forEach((info, key) => {
    if (info.channelId === channelId && !info.isStaggerPlaceholder) {
      itemStatuses[info.itemId] = {
        status: info.status, streamId: info.streamId,
        broadcastId: info.broadcastId, cycleCount: info.cycleCount,
        fps: info.fps, bitrate: info.bitrate, speed: info.speed,
        timeRemaining: Math.max(0, info.duration - (Date.now() - info.startedAt)),
        monetization: info.monetization,
        droppedFrames: info.droppedFrames || 0,
        networkErrors: info.networkErrors || 0
      };
    }
  });

  return { ...config, items, itemStatuses, activeItemCount: Object.keys(itemStatuses).length };
}

// Reorder queue items
function reorderQueueItems(channelId, itemIds) {
  const db = getDB();
  for (let i = 0; i < itemIds.length; i++) {
    db.run('UPDATE queue_items SET item_order = ? WHERE id = ? AND channel_id = ?', [i, itemIds[i], channelId]);
  }
  saveDB();
}

module.exports = {
  setFFmpegPaths, getFFmpegPath, getFFprobePath, parseSpintax,
  startStream, stopStream, getActiveStreams,
  startQueueRotation, stopQueueRotation, getQueueStatus,
  loadChannel, loadAllChannels, loadChannelTokens, saveChannelTokens,
  reorderQueueItems,
  activeStreams, activeRotations
};
