const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');
const { getDB, saveDB, addProcessLog, addStreamLog } = require('../inti/db');
const { encrypt, decrypt, getOAuth2Client, getAuthUrl, exchangeCodeForTokens, getYouTubeClient, getChannelInfo, findAvailablePort } = require('../inti/youtube');
const { mulaiOAuth } = require('../inti/oauth-headless');
const { telusuri, periksaBerkas } = require('../inti/files');
const { startStream, stopStream, getActiveStreams, startQueueRotation, stopQueueRotation, getQueueStatus, loadChannel, loadAllChannels, loadChannelTokens, saveChannelTokens, parseSpintax, reorderQueueItems, activeStreams, activeRotations } = require('../inti/queue');
const { validateLicense, activateLicense, getLicenseInfo } = require('../inti/license');
const profil = require('../inti/profil');
const logbuf = require('../inti/logbuf');
const kredensial = require('../inti/kredensial');
const oauthSesi = require('../inti/oauth-sesi');

// ── Pembantu alur login Google "browser user" (versi WEB) ──────────────
//  Panel di VPS tidak punya Chrome, jadi server tidak boleh membuka
//  browser. UI yang membuka URL izin di tab browser user; di sini kita
//  hanya menyiapkan sesi + memeriksa asal permintaan.

/** true bila panel dibuka dari mesin server sendiri (localhost). */
function aksesLokal(req) {
  const host = String(req.headers.host || '').split(':')[0].toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/**
 * Pastikan origin yang dikirim browser cocok dengan host permintaan.
 * Dipakai untuk menyusun redirect URI <origin>/oauth2callback — tanpa
 * pemeriksaan ini, origin kiriman klien bisa dipakai untuk mengalihkan
 * kode otorisasi ke alamat lain.
 */
function originSah(req, dikirim) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  let u;
  try { u = new URL(String(dikirim || '')); } catch (_) { u = null; }
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
    throw new Error('Alamat panel tidak dikenal. Buka panel lewat domain/IP yang benar, lalu ulangi.');
  }
  if (u.host !== host) {
    throw new Error('Alamat panel (' + u.host + ') tidak cocok dengan alamat yang diakses (' + host + '). Muat ulang halaman lalu ulangi.');
  }
  return u.origin;
}

/** Ambil kode otorisasi dari URL hasil redirect Google (atau kode mentah). */
function kodeDari(teks) {
  const s = String(teks || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.searchParams.get('code') || '';
  } catch (_) {
    // bukan URL utuh → anggap kode mentah (mis. "4/0Aabc...")
    return s.replace(/^code=/i, '').split('&')[0];
  }
}

// ═══════════════════════════════════════════
//  Login Google — alur "browser milik user" (versi WEB)
//  Lihat penjelasan lengkap di src/inti/oauth-sesi.js
// ═══════════════════════════════════════════

// Siapkan URL izin Google untuk dibuka di tab browser user.
router.post('/channels/:id/oauth-web', (req, res) => {
  try {
    const mode = (req.body && req.body.mode) || 'otomatis';
    // Mode "salin" memakai http://localhost:<port> (tipe Desktop app),
    // jadi tidak butuh origin. Mode "otomatis" butuh origin yang sah.
    const origin = (mode === 'otomatis') ? originSah(req, req.body && req.body.origin) : '';
    const hasil = oauthSesi.mulai({
      channelId: req.params.id,
      origin,
      mode,
      credentialId: (req.body && (req.body.credentialId || req.body.kredensialId)) || ''
    });
    logbuf.ingat('oauth', `URL izin Google disiapkan (channel ${req.params.id}, mode ${hasil.mode})`);
    res.json({ ok: true, ...hasil });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Pantau status sesi login (dipanggil UI berulang / polling).
router.get('/oauth/status', (req, res) => {
  res.json(oauthSesi.status(req.query.state));
});

// Selesaikan login dari URL/kode yang ditempel user (mode "salin").
router.post('/oauth/selesaikan', async (req, res) => {
  const { state, url, kode } = req.body || {};
  const code = kode || kodeDari(url);
  if (!state) return res.status(400).json({ error: 'Sesi (state) tidak dikirim' });
  if (!code) {
    return res.status(400).json({
      error: 'Kode otorisasi tidak ditemukan. Tempel SELURUH alamat di address bar (yang memuat "code=").'
    });
  }
  try {
    const hasil = await oauthSesi.selesaikan(state, code);
    res.json({ ok: true, ...hasil });
  } catch (e) {
    addProcessLog('error', 'OAuth', `Gagal menukar kode (tempel): ${e.message}`);
    logbuf.galat('oauth', `Gagal menyelesaikan login: ${e.message}`);
    res.status(400).json({ error: e.message });
  }
});

// ═══════════════════════════════════════════
//  License Routes
// ═══════════════════════════════════════════

router.get('/license/status', (req, res) => {
  const db = getDB();
  const info = getLicenseInfo(db);
  const validation = validateLicense(info);
  res.json({ ...validation, license: info ? { key: info.key, activated_at: info.activated_at, expires_at: info.expires_at } : null });
});

router.post('/license/activate', (req, res) => {
  const { key } = req.body;
  if (!key) return res.status(400).json({ error: 'License key required' });
  const db = getDB();
  const result = activateLicense(db, key);
  res.json(result);
});

// ═══════════════════════════════════════════
//  Channel Routes
// ═══════════════════════════════════════════

router.get('/channels', (req, res) => {
  const channels = loadAllChannels();
  const db = getDB();
  const enriched = channels.map(ch => {
    const streams = [];
    activeStreams.forEach((s, id) => {
      if (s.channelId === ch.id) streams.push({ id, status: s.status, video: s.videoFile, uptime: Math.round((Date.now() - s.startTime) / 1000) });
    });
    const tokens = loadChannelTokens(ch.id);

    // Profil Chrome milik channel ini (1 channel = 1 profil). Dulu tidak
    // pernah dikirim, jadi kartu channel tidak menunjukkan profilnya.
    // PENTING: UI (kartuChannel) membaca `profile_slug` — pakai nama itu.
    // Alias `profil_*` dipertahankan supaya pemakai lama tidak rusak.
    // Catatan: status hidup/mati profil TIDAK dihitung di sini karena
    // profil.statusProfil() bersifat async dan memanggil HTTP ke Chrome —
    // itu sudah dilaporkan oleh GET /api/studio/profiles.
    let profile_slug = '', profile_nama = '', profile_akun = '';
    try {
      const rs = db.exec('SELECT slug, nama, google_email FROM chrome_profiles WHERE channel_id = ? LIMIT 1', [ch.id]);
      if (rs.length && rs[0].values.length) {
        const v = rs[0].values[0];
        profile_slug = v[0] || '';
        profile_nama = v[1] || '';
        profile_akun = v[2] || '';
      }
    } catch (_) {}
    // Channel lama mungkin menyimpan tautan profil di barisnya sendiri
    if (!profile_slug && ch.profileSlug) profile_slug = ch.profileSlug;

    // ── Identitas gabungan: channel + akun Google + profil Chrome ─────
    //  Satu channel = satu akun Google = satu profil Chrome. Datanya
    //  dibaca dari profil (paling akurat, dibaca dari Preferences Chrome)
    //  dengan cadangan dari kolom channel.
    const uaInfo = profile_slug ? profil.infoUA(profile_slug) : null;
    const akunProfil = profile_slug
      ? (() => { try { return profil.akunGoogle(profile_slug); } catch (_) { return []; } })()
      : [];
    const google_email = (akunProfil[0] && akunProfil[0].email) || profile_akun || ch.googleEmail || '';
    const uaNilai = (uaInfo && uaInfo.userAgent) || ch.userAgent || '';
    const uaRingkas = (uaInfo && uaInfo.ringkas) || (uaNilai ? 'UA tersimpan' : '');
    // Pool kredensial OAuth (satu channel bisa banyak; rolling otomatis)
    let credential_label = '';
    let credential_ids = [];
    let credential_labels = [];
    try {
      const mod = require('../inti/kredensial');
      const pool = mod.poolUntukChannel(ch.id);
      credential_ids = pool.map(k => k.id);
      credential_labels = pool.map(k => k.label || k.clientId || k.id);
      const kr = mod.kredensialUntukChannel(ch.id);
      credential_label = kr ? (kr.label || kr.clientId || '') : (credential_labels[0] || '');
    } catch (_) {}

    const kredIdChannel = credential_ids[0] || '';
    return {
      ...ch, activeStreams: streams.length, streams,
      //  Kredensial sah bila channel punya Client ID/Secret SENDIRI **atau**
      //  menunjuk kredensial OAuth di menu Setting (`credential_id`).
      //  Sebelumnya hanya jalur pertama yang dihitung, sehingga channel yang
      //  memakai kredensial bersama selalu tampak "tanpa kredensial".
      hasYouTubeCreds: !!((ch.youtubeClientId && ch.youtubeClientSecret !== '') || kredIdChannel),
      hasTokens: !!tokens,

      // ── Status sambungan Google/YouTube ──────────────────────────────
      //  AKAR BUG "sudah login tapi status masih Belum login":
      //  loadAllChannels() mengirim camelCase `youtubeChannelId`, sedangkan
      //  UI membaca `youtube_channel_id` / `oauth_connected` — dua-duanya
      //  tidak ada, jadi status selalu "Belum login". Sekarang dikirim
      //  dengan KEDUA gaya penamaan (pelajaran yang sama seperti
      //  `profil_slug` vs `profile_slug`).
      youtube_channel_id: ch.youtubeChannelId || '',
      youtube_channel_name: ch.youtubeChannelName || '',
      youtubeChannelId: ch.youtubeChannelId || '',
      youtubeChannelName: ch.youtubeChannelName || '',
      oauth_connected: !!(ch.youtubeChannelId || tokens),
      google_connected: !!(ch.youtubeChannelId || tokens),
      thumbnail: ch.thumbnail || '',
      subscriber_count: ch.subscriberCount || 0,
      video_count: ch.videoCount || 0,

      profile_slug, profile_nama, profile_akun,
      profil_slug: profile_slug, profil_nama: profile_nama, profil_akun: profile_akun,
      // Identitas gabungan (dipakai kartu channel & tombol login)
      google_email,
      googleEmail: google_email,
      akun_google: akunProfil,
      // User Agent — dikirim dengan KEDUA gaya penamaan (pelajaran dari
      // kasus `profil_slug` vs `profile_slug`: jangan biarkan UI dan
      // backend berbeda nama kunci).
      user_agent: uaNilai,
      userAgent: uaNilai,
      user_agent_ringkas: uaRingkas,
      userAgentRingkas: uaRingkas,
      userAgentSumber: (uaInfo && uaInfo.sumber) || '',
      userAgentDikunci: uaInfo ? uaInfo.dikunci : false,
      credential_id: kredIdChannel,
      credentialId: kredIdChannel,
      credential_ids: credential_ids,
      credentialIds: credential_ids,
      credential_label, credentialLabel: credential_label,
      credential_labels: credential_labels,
      credential_status: (() => {
        try {
          const tokenMod = require('../inti/token');
          return tokenMod.statusKredensialChannel(ch.id, credential_ids).map((s, i) => ({
            ...s,
            label: credential_labels[i] || s.id
          }));
        } catch (_) {
          return credential_ids.map((id, i) => ({ id, label: credential_labels[i] || id, tersambung: false }));
        }
      })(),
      credentialLabels: credential_labels
    };
  });
  // Bentuk baku: { ok, total, channels }. UI lama yang membaca array
  // langsung tetap dilayani lewat kunci `channels`.
  res.json({ ok: true, total: enriched.length, channels: enriched });
});

router.post('/channels', (req, res) => {
  const {
    name, rtmpUrl, streamKey, youtubeClientId, youtubeClientSecret, email,
    // Baru: identitas gabungan + User Agent permanen
    userAgent, userAgentKode, credentialId, credentialIds, profileSlug
  } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });

  const id = uuidv4().slice(0, 8);
  const db = getDB();

  const daftarKredValidasi = [...new Set([]
    .concat(Array.isArray(credentialIds) ? credentialIds : [])
    .concat(credentialId ? [credentialId] : [])
    .filter(Boolean).map(String))];
  // Validasi dulu sebelum channel/profil dibuat: credential yang sudah dimiliki
  // channel lain tidak boleh diduplikasi ke channel baru.
  for (const kid of daftarKredValidasi) {
    const pemilik = kredensial.channelPakaiKredensial(kid);
    if (pemilik && pemilik.length) {
      throw new Error(`Credential ${kid} sudah dipakai channel "${pemilik[0].name || pemilik[0].id}". Satu credential hanya boleh dimiliki satu channel.`);
    }
  }

  // ── 1 channel = 1 akun Google = 1 profil Chrome ─────────────────────
  //  Profil dibuat LEBIH DULU supaya User Agent-nya sudah final dan
  //  permanen saat baris channel ditulis (UA tidak pernah gonta-ganti).
  let metaProfil = null;
  let galatProfil = '';
  try {
    metaProfil = profil.buatProfil({
      nama: name,
      label: name,
      catatan: email ? `Google: ${email}` : '',
      channelId: id,
      slug: profileSlug || undefined,
      userAgent,
      userAgentKode
    });
    logbuf.sukses('profil', `Profil Chrome dibuat untuk channel "${name}" (${metaProfil.slug}) · UA ${metaProfil.userAgentSumber}`);
  } catch (e) {
    galatProfil = e.message;
    logbuf.galat('profil', `Gagal membuat profil untuk channel "${name}": ${e.message}`);
  }

  db.run(`INSERT INTO channels
      (id, name, rtmp_url, stream_key, youtube_client_id, youtube_client_secret,
       google_email, profile_slug, user_agent, user_agent_kode, credential_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, name, rtmpUrl || '', streamKey || '',
      youtubeClientId || '', youtubeClientSecret ? encrypt(youtubeClientSecret) : '',
      email || '', (metaProfil && metaProfil.slug) || '',
      (metaProfil && metaProfil.userAgent) || '', userAgentKode || '',
      '']);

  if (metaProfil) {
    db.run(`INSERT OR REPLACE INTO chrome_profiles
      (slug, nama, label, catatan, start_url, user_agent, proxy, debug_port, channel_id, google_email)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [metaProfil.slug, metaProfil.nama, metaProfil.label, metaProfil.catatan,
        metaProfil.startUrl, metaProfil.userAgent, metaProfil.proxy,
        metaProfil.debugPort, id, email || '']);
  }

  saveDB();
  try {
    // Assignment sudah divalidasi sebelum channel dibuat.
    for (const kid of daftarKredValidasi) {
      kredensial.ikatKeChannel(kid, [id], { gantiSemua: false });
    }
  } catch (_) {}

  res.json({
    id, name,
    rtmpUrl: rtmpUrl || '',
    hasYouTubeCreds: !!(youtubeClientId && youtubeClientSecret),
    profil: metaProfil,
    profile_slug: (metaProfil && metaProfil.slug) || '',
    user_agent: (metaProfil && metaProfil.userAgent) || '',
    google_email: email || '',
    ...(galatProfil ? { peringatanProfil: galatProfil } : {})
  });
});

router.put('/channels/:id', (req, res) => {
  const { name, rtmpUrl, streamKey, youtubeClientId, youtubeClientSecret } = req.body;
  const channel = loadChannel(req.params.id);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });

  const db = getDB();
  const updates = [];
  const params = [];
  if (name !== undefined) { updates.push('name = ?'); params.push(name); }
  if (rtmpUrl !== undefined) { updates.push('rtmp_url = ?'); params.push(rtmpUrl); }
  if (streamKey !== undefined) { updates.push('stream_key = ?'); params.push(streamKey); }
  if (youtubeClientId !== undefined) { updates.push('youtube_client_id = ?'); params.push(youtubeClientId); }
  if (youtubeClientSecret !== undefined) { updates.push('youtube_client_secret = ?'); params.push(youtubeClientSecret ? encrypt(youtubeClientSecret) : ''); }

  if (updates.length > 0) {
    params.push(req.params.id);
    db.run(`UPDATE channels SET ${updates.join(', ')} WHERE id = ?`, params);
    saveDB();
  }

  res.json({ success: true });
});

router.delete('/channels/:id', (req, res) => {
  const channelId = req.params.id;
  activeStreams.forEach((s, id) => {
    if (s.channelId === channelId && s.process) {
      s.process.kill('SIGKILL');
      activeStreams.delete(id);
    }
  });

  const db = getDB();

  // Hapus profil Chrome milik channel ini (1 channel = 1 profil) supaya
  // tidak menyisakan profil yatim yang tidak bisa dibuka lagi dari UI.
  let profilDihapus = [];
  try {
    const hasil = db.exec('SELECT slug FROM chrome_profiles WHERE channel_id = ?', [channelId]);
    const slugList = (hasil[0] ? hasil[0].values.map(b => b[0]) : []).filter(Boolean);
    for (const slug of slugList) {
      try {
        profil.tutupChrome(slug);
      } catch (_) { /* Chrome mungkin memang tidak jalan */ }
      try {
        profil.hapusProfil(slug);
        profilDihapus.push(slug);
        logbuf.ingat('profil', `Profil ${slug} dihapus bersama channel ${channelId}`);
      } catch (e) {
        logbuf.galat('profil', `Gagal hapus profil ${slug}: ${e.message}`);
      }
    }
  } catch (e) {
    logbuf.galat('profil', `Gagal membaca profil channel ${channelId}: ${e.message}`);
  }

  db.run('DELETE FROM chrome_profiles WHERE channel_id = ?', [channelId]);
  db.run('DELETE FROM channels WHERE id = ?', [channelId]);
  db.run('DELETE FROM oauth_tokens WHERE channel_id = ?', [channelId]);
  db.run('DELETE FROM queue_items WHERE channel_id = ?', [channelId]);
  db.run('DELETE FROM queue_config WHERE channel_id = ?', [channelId]);
  saveDB();

  res.json({ success: true, profilDihapus });
});

// ═══════════════════════════════════════════
//  Penjelajah Berkas — dipakai saat berjalan di browser (profil Chrome),
//  karena browser tidak memberi path berkas asli dari <input type="file">.
// ═══════════════════════════════════════════

// GET /files/browse?dir=<folder>&mode=video|gambar
router.get('/files/browse', (req, res) => {
  try {
    res.json(telusuri(req.query.dir, req.query.mode));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /files/check — pastikan berkas yang dipilih benar-benar ada
router.post('/files/check', (req, res) => {
  const daftar = Array.isArray(req.body && req.body.paths) ? req.body.paths : [];
  res.json({ hasil: daftar.map(p => ({ path: p, ...periksaBerkas(p) })) });
});

// GET /files/home — folder awal (Videos / Downloads / home)
router.get('/files/home', (req, res) => {
  const { folderAwal, daftarDrive } = require('../inti/files');
  res.json({ dir: folderAwal(), drive: daftarDrive() });
});

// ═══════════════════════════════════════════
//  OAuth Routes (returns URL for Electron BrowserWindow)
// ═══════════════════════════════════════════

router.get('/channels/:id/oauth-url', (req, res) => {
  const channel = loadChannel(req.params.id);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });
  if (!channel.youtubeClientId || !channel.youtubeClientSecret) {
    return res.status(400).json({ error: 'Channel missing YouTube OAuth credentials' });
  }

  try {
    const clientId = channel.youtubeClientId;
    const clientSecret = decrypt(channel.youtubeClientSecret);
    const oauth2Client = getOAuth2Client(clientId, clientSecret);
    const redirectUri = req.query.redirect_uri || null;
    const authUrl = getAuthUrl(oauth2Client, `channel_${channel.id}`, redirectUri);
    res.json({ authUrl });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /channels/:id/oauth-start — OAuth penuh dari sisi server.
// Dipakai mode browser (profil Chrome): halaman izin Google dibuka DI DALAM
// profil Chrome milik channel itu sendiri, lalu kode ditangkap di localhost.
//
// Alasan dibuka di profil channel (permintaan user): "Channel & Akun Google
// dan Profil Chrome datanya jadi satu... biar login email + login auth juga
// pakai dari profil sesuai channelnya agar tidak perlu login 2 kali".
// Jadi user cukup login Google sekali di profil channel; login OAuth-nya
// memakai akun yang sama karena berjalan di profil itu.
router.post('/channels/:id/oauth-start', async (req, res) => {
  const channel = loadChannel(req.params.id);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });

  // Sumber kredensial: channel sendiri → kalau kosong, pakai kredensial
  // menu Setting (multi-kredensial, dipilih otomatis yang masih punya kuota).
  const requestedCredentialId = (req.body && (req.body.credentialId || req.body.kredensialId)) || '';
  let clientId = channel.youtubeClientId || '';
  let clientSecret = channel.youtubeClientSecret ? decrypt(channel.youtubeClientSecret) : '';
  let kredId = '';
  // Jika user memilih credential tertentu, WAJIB gunakan credential itu.
  // Jangan diam-diam jatuh kembali ke project lama yang quotanya habis.
  if (requestedCredentialId) {
    const dipilih = kredensial.cari(requestedCredentialId);
    if (!dipilih || !dipilih.clientId || !dipilih.clientSecret) {
      return res.status(400).json({ error: 'Kredensial OAuth yang dipilih tidak ditemukan / belum lengkap.' });
    }
    const pemilik = kredensial.channelPakaiKredensial(dipilih.id);
    if (!pemilik.some(x => String(x.id) === String(channel.id))) {
      return res.status(409).json({ error: `Credential ${dipilih.label || dipilih.id} bukan milik channel ini. Simpan credential tersebut ke channel ini terlebih dahulu.` });
    }
    clientId = dipilih.clientId;
    clientSecret = dipilih.clientSecret;
    kredId = dipilih.id;
  }
  if (!clientId || !clientSecret) {
    const kred = kredensial.kredensialUntukChannel(channel.id);
    if (kred) {
      clientId = kred.clientId;
      clientSecret = kred.clientSecret;
      kredId = kred.id;
    }
  }
  if (!clientId || !clientSecret) {
    return res.status(400).json({
      error: 'Belum ada Client ID / Client Secret. Isi dulu di menu Setting → Kredensial OAuth.'
    });
  }

  // ── Versi WEB: jangan pernah buka browser di mesin server ────────────
  //  Saat panel dipakai dari jarak jauh (VPS), yang harus membuka halaman
  //  izin Google adalah browser USER. Mesin server tidak punya Chrome,
  //  sehingga alur lama selalu gagal dengan:
  //     "Gagal buka profil <nama>: Chrome/Edge/Brave tidak ditemukan
  //      di komputer ini — pakai browser sistem"
  //  Alur ini dialihkan ke "browser user" (src/inti/oauth-sesi.js) yang
  //  memakai sesi Google yang SUDAH ADA di browser user.
  if (!aksesLokal(req)) {
    try {
      const dikirim = (req.body && req.body.mode) || '';
      const mode = dikirim || ((req.body && req.body.origin) ? 'otomatis' : 'salin');
      const origin = (mode === 'otomatis') ? originSah(req, (req.body && req.body.origin) || '') : '';
      const hasil = oauthSesi.mulai({ channelId: channel.id, origin, mode, credentialId: requestedCredentialId });
      logbuf.ingat('oauth', `Login channel "${channel.name}" dialihkan ke alur browser user (mode ${hasil.mode})`);
      return res.json({ ok: true, butuhBukaDiBrowser: true, ...hasil });
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
  }

  try {
    // Port bebas untuk menangkap redirect Google
    const port = await findAvailablePort();
    const redirectUri = `http://localhost:${port}`;

    const oauth2Client = getOAuth2Client(clientId, clientSecret, redirectUri);
    const state = `channel_${channel.id}`;
    const authUrl = getAuthUrl(oauth2Client, state, redirectUri);

    // ── Buka di profil Chrome milik channel ini (kalau ada) ──────────
    let profilSlug = '';
    try {
      const dbx = getDB();
      const rs = dbx.exec('SELECT slug FROM chrome_profiles WHERE channel_id = ? LIMIT 1', [channel.id]);
      if (rs.length && rs[0].values.length) profilSlug = rs[0].values[0][0] || '';
    } catch (_) {}

    let caraBuka = 'browser-sistem';
    if (profilSlug) {
      try {
        const r = await profil.bukaUrlDiProfil(profilSlug, authUrl);
        caraBuka = 'profil-channel:' + (r && r.cara);
        logbuf.ingat('oauth', `Halaman izin Google dibuka di profil "${profilSlug}" channel ${channel.id}`);
      } catch (e) {
        logbuf.galat('oauth', `Gagal buka profil ${profilSlug}: ${e.message} — pakai browser sistem`);
      }
    }
    if (caraBuka === 'browser-sistem') {
      const { bukaBrowser } = require('../inti/oauth-headless');
      await bukaBrowser(authUrl);
    }

    const hasil = await mulaiOAuth({ authUrl, channelId: channel.id, port, sudahDibuka: true });

    if (hasil.error) {
      addProcessLog('error', 'OAuth', `Gagal untuk channel ${channel.name}: ${hasil.error}`);
      return res.status(400).json({ error: hasil.error === 'timeout' ? 'Waktu habis — coba lagi.' : hasil.error });
    }

    const tokens = await exchangeCodeForTokens(oauth2Client, hasil.code, hasil.redirectUri);
    oauth2Client.setCredentials(tokens);
    // Login Gmail/channel selesai saat token diterbitkan. Jangan panggil
    // channels.list() di tahap OAuth karena request itu memakai quota YouTube.
    const channelInfo = { id: '', name: '', thumbnail: '', subscriberCount: 0, videoCount: 0 };
    const metadataTertunda = true;
    const metadataError = 'Lookup channel ditunda agar login Google tidak memakai quota YouTube.';
    saveChannelTokens(channel.id, tokens, '', '', kredId);

    // Catat pemakaian kuota kredensial (realtime sisa/total di menu Setting)
    try {
      if (kredId) kredensial.catat(kredId, 'channel');
      kredensial.catat(kredId || 'channel:' + channel.id, 'oauth');
    } catch (_) {}

    // ── Akun Google yang benar-benar login: baca dari profil ─────────
    let emailProfil = '';
    if (profilSlug) {
      try {
        const akun = profil.akunGoogle(profilSlug);
        emailProfil = (akun[0] && akun[0].email) || '';
      } catch (_) {}
    }

    const db = getDB();
    db.run(`UPDATE channels SET youtube_channel_id = CASE WHEN ? <> '' THEN ? ELSE youtube_channel_id END,
            youtube_channel_name = CASE WHEN ? <> '' THEN ? ELSE youtube_channel_name END,
            thumbnail = CASE WHEN ? <> '' THEN ? ELSE thumbnail END,
            subscriber_count = CASE WHEN ? > 0 THEN ? ELSE subscriber_count END,
            video_count = CASE WHEN ? > 0 THEN ? ELSE video_count END,
            google_email = CASE WHEN ? <> '' THEN ? ELSE google_email END
            WHERE id = ?`,
      [channelInfo.id, channelInfo.id, channelInfo.name, channelInfo.name,
        channelInfo.thumbnail, channelInfo.thumbnail, Number(channelInfo.subscriberCount)||0, Number(channelInfo.subscriberCount)||0,
        Number(channelInfo.videoCount)||0, Number(channelInfo.videoCount)||0,
        emailProfil, emailProfil, channel.id]);
    saveDB();

    // Simpan juga ke profil supaya identitas channel & profil seragam
    if (profilSlug && emailProfil) {
      try {
        const meta = profil.bacaMeta(profilSlug) || {};
        profil.tulisMeta(profilSlug, {
          ...meta,
          googleEmail: emailProfil,
          youtubeChannelId: channelInfo.id,
          youtubeChannelName: channelInfo.name
        });
      } catch (_) {}
    }

    addProcessLog('info', 'OAuth', `Connected: ${channelInfo.name} to channel ${channel.name}`);
    res.json({
      success: true,
      youtubeChannel: channelInfo,
      metadataTertunda,
      dibukaDi: caraBuka,
      profil: profilSlug,
      google_email: emailProfil
    });
  } catch (e) {
    addProcessLog('error', 'OAuth', `oauth-start error: ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});

router.post('/channels/:id/oauth-callback', async (req, res) => {
  const { code, redirectUri } = req.body;
  if (!code) return res.status(400).json({ error: 'Authorization code required' });

  const channel = loadChannel(req.params.id);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });

  try {
    const clientId = channel.youtubeClientId;
    const clientSecret = decrypt(channel.youtubeClientSecret);
    const oauth2Client = getOAuth2Client(clientId, clientSecret);
    const tokens = await exchangeCodeForTokens(oauth2Client, code, redirectUri);

    // OAuth selesai ketika token diterbitkan. Jangan memakai channels.list()
    // pada callback karena login channel tidak membutuhkan quota Data API.
    oauth2Client.setCredentials(tokens);
    const channelInfo = { id: '', name: '', thumbnail: '', subscriberCount: 0, videoCount: 0 };
    const metadataTertunda = true;
    saveChannelTokens(channel.id, tokens, '', '', '');

    // Update channel info
    const db = getDB();
    db.run('UPDATE channels SET youtube_channel_id = ?, youtube_channel_name = ?, thumbnail = ?, subscriber_count = ?, video_count = ? WHERE id = ?',
      [channelInfo.id, channelInfo.name, channelInfo.thumbnail, channelInfo.subscriberCount, channelInfo.videoCount, channel.id]);
    saveDB();

    addProcessLog('info', 'OAuth', `Connected: ${channelInfo.name} to channel ${channel.name}`);
    res.json({ success: true, youtubeChannel: channelInfo, metadataTertunda });
  } catch (e) {
    addProcessLog('error', 'OAuth', `Callback error: ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});

router.get('/channels/:id/youtube-status', (req, res) => {
  const channel = loadChannel(req.params.id);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });

  const tokens = loadChannelTokens(req.params.id);
  res.json({
    hasCredentials: !!(channel.youtubeClientId && channel.youtubeClientSecret !== ''),
    hasTokens: !!tokens,
    connected: !!(channel.youtubeClientId && channel.youtubeClientSecret !== '' && tokens),
    youtubeChannelId: channel.youtubeChannelId || null,
    youtubeChannelName: channel.youtubeChannelName || null
  });
});

// ═══════════════════════════════════════════
//  Live Stream Routes
// ═══════════════════════════════════════════

router.get('/streams', (req, res) => {
  res.json(getActiveStreams());
});

router.post('/streams/start', async (req, res) => {
  try {
    const { channelId, videoFile, title, description, privacy, tags, categoryId, thumbnailUrl, loop, videoBitrate, audioBitrate, resolution, monetization, vertical, verticalStyle } = req.body;
    if (!channelId || !videoFile) return res.status(400).json({ error: 'channelId and videoFile required' });

    const result = await startStream(channelId, videoFile, {
      title, description, privacy, tags, categoryId, thumbnailUrl, loop,
      videoBitrate, audioBitrate, resolution,
      vertical: vertical ? true : false,
      verticalStyle,
      monetization: monetization ? true : false
    });
    // Laporkan mode vertikal ke UI supaya menu Live Vertikal bisa menampilkan
    // resolusi & gaya yang benar-benar dipakai.
    const vPlan = vertical ? require('../inti/vertical').buildVerticalArgs({ verticalStyle, resolution }) : null;
    res.json(Object.assign({}, result, {
      vertical: !!vertical,
      verticalStyle: vertical ? (verticalStyle || require('../inti/vertical').DEFAULT_STYLE) : null,
      resolution: vPlan ? vPlan.size : (result.resolution || null)
    }));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Pilihan mode vertikal (9:16 / layar HP) untuk UI
router.get('/vertical/options', (req, res) => {
  const vertical = require('../inti/vertical');
  res.json({
    success: true,
    sizes: vertical.listSizes(),
    styles: vertical.listStyles(),
    defaultSize: vertical.DEFAULT_SIZE,
    defaultStyle: vertical.DEFAULT_STYLE
  });
});

router.post('/streams/:id/stop', async (req, res) => {
  try {
    const result = await stopStream(req.params.id);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.delete('/streams/:id', async (req, res) => {
  try {
    const stream = activeStreams.get(req.params.id);
    if (!stream) return res.status(404).json({ error: 'Stream not found' });
    stream.autoReconnect = false;
    if (stream.process && !stream.process.killed) stream.process.kill('SIGKILL');
    activeStreams.delete(req.params.id);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══════════════════════════════════════════
//  Queue Routes
// ═══════════════════════════════════════════

router.get('/queues', (req, res) => {
  const db = getDB();
  const configs = db.exec('SELECT * FROM queue_config');
  const channels = loadAllChannels();
  const result = {};

  if (configs[0]) {
    for (const row of configs[0].values) {
      const channelId = row[0];
      const ch = channels.find(c => c.id === channelId);
      result[channelId] = {
        ...getQueueStatus(channelId),
        channelName: ch ? ch.name : channelId
      };
    }
  }
  res.json(result);
});

router.get('/queues/:channelId', (req, res) => {
  res.json(getQueueStatus(req.params.channelId));
});

router.post('/queues/:channelId', (req, res) => {
  const { queue, gapDuration } = req.body;
  const channelId = req.params.channelId;
  const db = getDB();

  // Ensure config exists
  db.run('INSERT OR IGNORE INTO queue_config (channel_id, gap_duration) VALUES (?, ?)', [channelId, gapDuration || 3600000]);
  if (gapDuration !== undefined) {
    db.run('UPDATE queue_config SET gap_duration = ? WHERE channel_id = ?', [gapDuration, channelId]);
  }

  // Replace items
  db.run('DELETE FROM queue_items WHERE channel_id = ?', [channelId]);
  if (queue && queue.length > 0) {
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      db.run(`INSERT INTO queue_items (id, channel_id, video_file, title, description, thumbnail_url, tags, stream_key, duration, privacy, category_id, monetization, vertical, vertical_style, resolution, item_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [item.id || uuidv4().slice(0, 8), channelId, item.videoFile, item.title || '', item.description || '', item.thumbnailUrl || '', JSON.stringify(item.tags || []), item.streamKey || '', item.duration || 43200000, item.privacy || 'unlisted', item.categoryId || '10', item.monetization ? 1 : 0, item.vertical ? 1 : 0, item.verticalStyle || 'blur', item.resolution || '1920x1080', i]);
    }
  }
  saveDB();
  res.json({ success: true, queue: getQueueStatus(channelId) });
});

router.put('/queues/:channelId/item', (req, res) => {
  const channelId = req.params.channelId;
  const item = req.body;
  if (!item.videoFile) return res.status(400).json({ error: 'videoFile required' });

  const db = getDB();
  db.run('INSERT OR IGNORE INTO queue_config (channel_id) VALUES (?)', [channelId]);

  const id = item.id || uuidv4().slice(0, 8);
  const existing = db.exec('SELECT id FROM queue_items WHERE id = ?', [id]);
  if (existing[0] && existing[0].values.length > 0) {
    db.run(`UPDATE queue_items SET video_file = ?, title = ?, description = ?, thumbnail_url = ?, tags = ?, stream_key = ?, duration = ?, privacy = ?, category_id = ?, monetization = ?, vertical = ?, vertical_style = ?, resolution = ? WHERE id = ?`,
      [item.videoFile, item.title || '', item.description || '', item.thumbnailUrl || '', JSON.stringify(item.tags || []), item.streamKey || '', item.duration || 43200000, item.privacy || 'unlisted', item.categoryId || '10', item.monetization ? 1 : 0, item.vertical ? 1 : 0, item.verticalStyle || 'blur', item.resolution || '1920x1080', id]);
  } else {
    const maxOrder = db.exec('SELECT MAX(item_order) FROM queue_items WHERE channel_id = ?', [channelId]);
    const order = maxOrder[0] && maxOrder[0].values[0][0] ? maxOrder[0].values[0][0] + 1 : 0;
    db.run(`INSERT INTO queue_items (id, channel_id, video_file, title, description, thumbnail_url, tags, stream_key, duration, privacy, category_id, monetization, vertical, vertical_style, resolution, item_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, channelId, item.videoFile, item.title || '', item.description || '', item.thumbnailUrl || '', JSON.stringify(item.tags || []), item.streamKey || '', item.duration || 43200000, item.privacy || 'unlisted', item.categoryId || '10', item.monetization ? 1 : 0, item.vertical ? 1 : 0, item.verticalStyle || 'blur', item.resolution || '1920x1080', order]);
  }
  saveDB();
  res.json({ success: true, id });
});

router.delete('/queues/:channelId/item/:itemId', (req, res) => {
  const db = getDB();
  db.run('DELETE FROM queue_items WHERE id = ? AND channel_id = ?', [req.params.itemId, req.params.channelId]);
  saveDB();
  res.json({ success: true });
});

// Reorder queue items
router.put('/queues/:channelId/reorder', (req, res) => {
  const { itemIds } = req.body;
  if (!Array.isArray(itemIds)) return res.status(400).json({ error: 'itemIds array required' });
  reorderQueueItems(req.params.channelId, itemIds);
  res.json({ success: true });
});

router.post('/queues/:channelId/start', async (req, res) => {
  try {
    await startQueueRotation(req.params.channelId);
    res.json({ success: true, message: 'Queue rotation started' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/queues/:channelId/stop', async (req, res) => {
  try {
    await stopQueueRotation(req.params.channelId);
    res.json({ success: true, message: 'Queue rotation stopped' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ═══════════════════════════════════════════
//  Video Routes
// ═══════════════════════════════════════════

router.get('/videos', (req, res) => {
  const db = getDB();
  try {
    const result = db.exec('SELECT * FROM videos ORDER BY created_at DESC');
    if (!result[0]) return res.json([]);
    res.json(result[0].values.map(row => ({
      id: row[0], channelId: row[1], title: row[2], description: row[3],
      filePath: row[4], fileName: row[5], fileSize: row[6], duration: row[7],
      thumbnailPath: row[8], status: row[9], created_at: row[10]
    })));
  } catch { res.json([]); }
});

router.post('/videos', (req, res) => {
  const { title, filePath, fileName, fileSize, channelId } = req.body;
  if (!filePath || !fileName) return res.status(400).json({ error: 'filePath and fileName required' });

  const db = getDB();
  db.run(`INSERT INTO videos (channel_id, title, file_path, file_name, file_size, status) VALUES (?, ?, ?, ?, ?, 'ready')`,
    [channelId || null, title || fileName, filePath, fileName, fileSize || 0]);
  saveDB();
  res.json({ success: true });
});

router.delete('/videos/:id', (req, res) => {
  const db = getDB();
  db.run('DELETE FROM videos WHERE id = ?', [req.params.id]);
  saveDB();
  res.json({ success: true });
});

// ═══════════════════════════════════════════
//  Analytics Routes
// ═══════════════════════════════════════════

router.get('/analytics/overview', (req, res) => {
  const db = getDB();
  try {
    const channels = db.exec('SELECT COUNT(*) FROM channels');
    const streams = getActiveStreams();
    const totalStreams = streams.length;
    const liveStreams = streams.filter(s => s.status === 'live').length;
    const logs = db.exec("SELECT COUNT(*) FROM stream_logs WHERE created_at > datetime('now', '-24 hours')");
    const totalUptime = streams.reduce((sum, s) => sum + (s.uptime || 0), 0);
    const avgHealth = streams.length > 0 ? Math.round(streams.reduce((sum, s) => sum + (s.healthScore || 0), 0) / streams.length) : 0;

    res.json({
      totalChannels: channels[0]?.values[0][0] || 0,
      totalActiveStreams: totalStreams,
      liveStreams,
      eventsLast24h: logs[0]?.values[0][0] || 0,
      totalUptime,
      avgHealth
    });
  } catch (e) {
    res.json({ totalChannels: 0, totalActiveStreams: 0, liveStreams: 0, eventsLast24h: 0, totalUptime: 0, avgHealth: 0 });
  }
});

router.get('/analytics/stream-history', (req, res) => {
  const db = getDB();
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  try {
    const result = db.exec('SELECT * FROM stream_logs ORDER BY id DESC LIMIT ?', [limit]);
    if (!result[0]) return res.json([]);
    res.json(result[0].values.map(row => ({
      id: row[0], channelId: row[1], channelName: row[2], streamId: row[3],
      event: row[4], message: row[5], details: row[6], created_at: row[7]
    })));
  } catch { res.json([]); }
});

// ═══════════════════════════════════════════
//  Health Routes
// ═══════════════════════════════════════════

router.get('/health/streams', (req, res) => {
  const streams = getActiveStreams();
  const health = streams.map(s => ({
    ...s,
    health: s.healthScore >= 80 ? 'good' : s.healthScore >= 50 ? 'warning' : 'critical',
    uptimeFormatted: formatUptime(s.uptime),
    dropRate: s.totalFrames > 0 ? ((s.droppedFrames / s.totalFrames) * 100).toFixed(2) + '%' : '0%'
  }));
  res.json(health);
});

router.get('/health/system', (req, res) => {
  const os = require('os');
  res.json({
    platform: os.platform(),
    arch: os.arch(),
    cpus: os.cpus().length,
    totalMemory: os.totalmem(),
    freeMemory: os.freemem(),
    uptime: os.uptime(),
    ffmpegPath: require('../inti/queue').getFFmpegPath(),
    activeStreams: activeStreams.size,
    activeRotations: activeRotations.size
  });
});

// ═══════════════════════════════════════════
//  Logs Routes
// ═══════════════════════════════════════════

router.get('/logs', (req, res) => {
  const db = getDB();
  const limit = Math.min(parseInt(req.query.limit) || 100, 500);
  const level = req.query.level;
  const source = req.query.source;

  let query = 'SELECT * FROM process_logs WHERE 1=1';
  const params = [];
  if (level) { query += ' AND level = ?'; params.push(level); }
  if (source) { query += ' AND source = ?'; params.push(source); }
  query += ' ORDER BY id DESC LIMIT ?';
  params.push(limit);

  try {
    const result = db.exec(query, params);
    if (!result[0]) return res.json([]);
    res.json(result[0].values.map(row => ({
      id: row[0], level: row[1], source: row[2], message: row[3], details: row[4], created_at: row[5]
    })));
  } catch { res.json([]); }
});

// ═══════════════════════════════════════════
//  Settings Routes
// ═══════════════════════════════════════════

router.get('/settings', (req, res) => {
  const db = getDB();
  try {
    const result = db.exec('SELECT * FROM settings');
    const settings = {};
    if (result[0]) {
      for (const row of result[0].values) {
        settings[row[0]] = row[1];
      }
    }
    res.json(settings);
  } catch { res.json({}); }
});

router.post('/settings', (req, res) => {
  const db = getDB();
  for (const [key, value] of Object.entries(req.body)) {
    db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, String(value)]);
  }
  saveDB();
  res.json({ success: true });
});

function formatUptime(seconds) {
  if (!seconds || seconds < 0) return '0s';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

module.exports = router;
