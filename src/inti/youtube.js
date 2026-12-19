const { google } = require('./google-mini');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const ENCRYPT_KEY = 'ytmads-desktop-2026-secure-enc-key';
const ALGORITHM = 'aes-256-cbc';
const REDIRECT_URI = 'http://127.0.0.1:7601/auth/callback';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function youtubeReason(err) {
  const body = err?.response?.data || err?.body || {};
  const list = body?.error?.errors || body?.errors || [];
  const first = Array.isArray(list) ? list[0] : null;
  return String(first?.reason || body?.error?.reason || body?.reason || '');
}

function isUserRateLimit(err) {
  const reason = youtubeReason(err);
  const msg = String(err?.message || '');
  return /userRequestsExceedRateLimit/i.test(reason) || /user requests exceed the rate limit/i.test(msg);
}

function markYouTubeError(err) {
  try {
    err.youtubeReason = youtubeReason(err);
    err.kode = err.response?.status || err.code || err.kode || 0;
    err.body = err.response?.data || err.body;
  } catch (_) {}
  return err;
}

async function panggilLiveDenganBackoff(fn, nama) {
  // Rate-limit Live Streaming bersifat per-user/periode waktu. Retry hanya
  // request yang gagal, bukan mengulang seluruh createBroadcast (yang bisa
  // membuat broadcast ganda).
  const tunggu = [2000, 5000, 10000, 15000];
  let terakhir;
  for (let i = 0; i <= tunggu.length; i++) {
    try {
      return await fn();
    } catch (e) {
      terakhir = markYouTubeError(e);
      if (!isUserRateLimit(terakhir) || i >= tunggu.length) throw terakhir;
      await sleep(tunggu[i]);
    }
  }
  throw terakhir;
}

function encrypt(text) {
  const iv = crypto.randomBytes(16);
  const key = crypto.scryptSync(ENCRYPT_KEY, 'salt', 32);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  return iv.toString('hex') + ':' + encrypted;
}

function decrypt(encryptedText) {
  if (!encryptedText || !encryptedText.includes(':')) return '';
  const parts = encryptedText.split(':');
  const iv = Buffer.from(parts[0], 'hex');
  const key = crypto.scryptSync(ENCRYPT_KEY, 'salt', 32);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  let decrypted = decipher.update(parts[1], 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

function getOAuth2Client(clientId, clientSecret, redirectUri) {
  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

function getAuthUrl(oauth2Client, state, redirectUri) {
  // OAuth login = memilih AKUN GOOGLE/CHANNEL.
  // Client ID/Secret hanya mengidentifikasi aplikasi OAuth, BUKAN akun channel.
  // Paksa account chooser supaya user bisa memilih Gmail baru walaupun browser
  // sedang login ke Gmail lain. Scope Analytics tidak diminta pada login awal;
  // itu tidak diperlukan untuk menghubungkan channel dan dapat diminta terpisah
  // saat fitur Analytics benar-benar dipakai.
  const scopes = [
    'openid',
    'email',
    'profile',
    'https://www.googleapis.com/auth/youtube'
  ];
  const params = {
    access_type: 'offline',
    scope: scopes,
    prompt: 'select_account consent',
    include_granted_scopes: true,
    state: state || 'ytmads-desktop'
  };
  if (redirectUri) params.redirect_uri = redirectUri;
  return oauth2Client.generateAuthUrl(params);
}

async function exchangeCodeForTokens(oauth2Client, code, redirectUri) {
  const params = { code };
  if (redirectUri) params.redirect_uri = redirectUri;
  const { tokens } = await oauth2Client.getToken(params);
  return tokens;
}

async function getYouTubeClient(clientId, clientSecret, tokens) {
  const oauth2Client = getOAuth2Client(clientId, clientSecret);
  oauth2Client.setCredentials(tokens);

  // Auto-refresh if expired
  if (tokens.expiry_date && Date.now() > tokens.expiry_date - 60000) {
    try {
      const { credentials } = await oauth2Client.refreshAccessToken();
      oauth2Client.setCredentials(credentials);
      return { youtube: google.youtube({ version: 'v3', auth: oauth2Client }), tokens: credentials, oauth2Client };
    } catch (e) {
      throw new Error('Token refresh failed: ' + e.message);
    }
  }

  return { youtube: google.youtube({ version: 'v3', auth: oauth2Client }), tokens, oauth2Client };
}

async function getChannelInfo(oauth2Client) {
  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });
  const res = await youtube.channels.list({ part: ['snippet', 'statistics', 'brandingSettings'], mine: true });
  const channel = res.data.items?.[0];
  return {
    id: channel?.id || 'unknown',
    name: channel?.snippet?.title || 'Unknown',
    thumbnail: channel?.snippet?.thumbnails?.default?.url || '',
    subscriberCount: parseInt(channel?.statistics?.subscriberCount || '0'),
    videoCount: parseInt(channel?.statistics?.videoCount || '0'),
    description: channel?.snippet?.description || ''
  };
}

async function getStreamHealth(youtube, streamId) {
  try {
    // Get live stream details for health metrics
    const res = await youtube.liveStreams.list({
      part: ['status', 'cdn', 'healthStatistics'],
      id: streamId
    });
    const stream = res.data.items?.[0];
    if (!stream) return null;

    return {
      status: stream.status?.streamStatus || 'unknown',
      healthStatus: stream.healthStatistics?.status || 'unknown',
      lastErrorMessage: stream.status?.healthStatus?.lastErrorMessage || '',
      frameRate: stream.cdn?.frameRate || '30fps',
      resolution: stream.cdn?.resolution || '1080p',
      ingestionAddress: stream.cdn?.ingestionInfo?.ingestionAddress || '',
      streamName: stream.cdn?.ingestionInfo?.streamName || ''
    };
  } catch (e) {
    console.error('[YouTube] Stream health error:', e.message);
    return null;
  }
}

async function createBroadcast(youtube, options) {
  const { title, description, privacy, categoryId, tags, monetization, vertical } = options;

  // 1. Create broadcast
  const broadcastRes = await panggilLiveDenganBackoff(() => youtube.liveBroadcasts.insert({
    part: ['snippet', 'status', 'contentDetails'],
    requestBody: {
      snippet: {
        title: title || 'YTmads Live Stream',
        description: description || '',
        scheduledStartTime: new Date().toISOString(),
        categoryId: categoryId || '10'
      },
      status: {
        privacyStatus: privacy || 'unlisted',
        selfDeclaredMadeForKids: false,
        madeForKids: false
      },
      contentDetails: {
        enableAutoStart: true,
        enableAutoStop: true,
        latencyPreference: 'normal',
        enableDvr: true,
        enableEmbed: true,
        recordFromStart: true
      }
    }
  }), 'liveBroadcasts.insert');

  const broadcast = broadcastRes.data;

  // 2. Create stream
  //    Untuk video VERTIKAL (9:16), YouTube wajib diberi tahu lewat
  //    cdn.resolution = 'variable' + cdn.frameRate = 'variable',
  //    supaya YouTube mendeteksi sendiri ukuran & fps stream.
  const isVertical = !!vertical;
  const streamRes = await panggilLiveDenganBackoff(() => youtube.liveStreams.insert({
    part: ['snippet', 'cdn'],
    requestBody: {
      snippet: { title: `Stream for ${title || 'YTmads'}` },
      cdn: {
        frameRate: isVertical ? 'variable' : '30fps',
        ingestionType: 'rtmp',
        resolution: isVertical ? 'variable' : '1080p'
      }
    }
  }), 'liveStreams.insert');

  const liveStream = streamRes.data;

  // 3. Bind broadcast to stream
  await panggilLiveDenganBackoff(() => youtube.liveBroadcasts.bind({
    part: ['id', 'contentDetails'],
    id: broadcast.id,
    streamId: liveStream.id
  }), 'liveBroadcasts.bind');

  const rtmpUrl = liveStream.cdn.ingestionInfo.ingestionAddress;
  const streamKey = liveStream.cdn.ingestionInfo.streamName;

  return {
    broadcastId: broadcast.id,
    streamId: liveStream.id,
    rtmpUrl,
    streamKey,
    broadcastStatus: broadcast.status?.lifeCycleStatus
  };
}

async function endBroadcast(youtube, broadcastId, tags) {
  if (!broadcastId) return { success: false, reason: 'no_broadcastId' };
  try {
    await youtube.liveBroadcasts.transition({
      broadcastStatus: 'complete',
      id: broadcastId,
      part: 'status'
    });

    // Set tags on VOD after broadcast ends
    if (tags && tags.length > 0) {
      try {
        await new Promise(resolve => setTimeout(resolve, 5000));
        await youtube.videos.update({
          part: ['snippet'],
          requestBody: { id: broadcastId, snippet: { tags } }
        });
      } catch (e) {
        console.error('[YouTube] Error setting VOD tags:', e.message);
      }
    }

    return { success: true };
  } catch (e) {
    return { success: false, reason: e.message };
  }
}

async function setThumbnail(youtube, broadcastId, thumbnailUrl) {
  if (!thumbnailUrl || !broadcastId) return;
  try {
    // Download thumbnail to temp file, then upload
    const tmpDir = require('os').tmpdir();
    const tmpPath = path.join(tmpDir, `thumb-${Date.now()}.jpg`);

    await new Promise((resolve, reject) => {
      const client = thumbnailUrl.startsWith('https') ? https : http;
      client.get(thumbnailUrl, (res) => {
        if (res.statusCode === 301 || res.statusCode === 302) {
          client.get(res.headers.location, (res2) => {
            const ws = fs.createWriteStream(tmpPath);
            res2.pipe(ws);
            ws.on('finish', resolve);
            ws.on('error', reject);
          });
        } else {
          const ws = fs.createWriteStream(tmpPath);
          res.pipe(ws);
          ws.on('finish', resolve);
          ws.on('error', reject);
        }
      }).on('error', reject);
    });

    await youtube.thumbnails.set({
      videoId: broadcastId,
      media: { mimeType: 'image/jpeg', body: fs.createReadStream(tmpPath) }
    });

    try { fs.unlinkSync(tmpPath); } catch {}
  } catch (e) {
    console.error('[YouTube] Thumbnail error:', e.message);
  }
}



// Find available port for OAuth callback
function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = require('net').createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

module.exports = {
  encrypt, decrypt, getOAuth2Client, getAuthUrl, exchangeCodeForTokens, findAvailablePort,
  getYouTubeClient, getChannelInfo, createBroadcast, endBroadcast, setThumbnail,
  getStreamHealth, REDIRECT_URI
};
