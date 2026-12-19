// ═══════════════════════════════════════════════════════════
//  YTmads Studio — ANALYTIC BANYAK CHANNEL
//
//  Menarik data dari:
//    • YouTube Data API v3        → jumlah subscriber, jumlah video
//    • YouTube Analytics API v2   → tayangan, jam tonton, subscriber
//                                    bertambah/berkurang, pendapatan
//
//  Sumber kredensial per channel: tabel `channels`
//  (youtube_client_id + youtube_client_secret) dan token OAuth
//  tersimpan di tabel `oauth_tokens`.
//
//  Hasil disimpan ke tabel `analytic_snapshot` sebagai cache,
//  sehingga halaman Analytic tetap ada isinya walau sedang offline.
// ═══════════════════════════════════════════════════════════
'use strict';

const https = require('https');
const { URL } = require('url');

const db = require('./db');
const logbuf = require('./logbuf');

// ── Panggilan HTTPS JSON ──────────────────────────────────────────────
function ambilJson(url, headers = {}, timeout = 25000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: 'GET',
      headers: { 'User-Agent': 'YTmadsStudio/1.0', ...headers }, timeout
    }, (res) => {
      let buf = '';
      res.on('data', d => buf += d);
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(buf); } catch (_) {}
        if (res.statusCode >= 400) {
          const pesan = j && j.error && j.error.message ? j.error.message : ('HTTP ' + res.statusCode);
          return reject(new Error(pesan));
        }
        if (!j) return reject(new Error('Jawaban tidak terbaca'));
        resolve(j);
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

// ── Ambil klien OAuth dari kredensial channel ─────────────────────────
function kredensialChannel(channelId) {
  const d = db.getDB();
  if (!d) return null;
  try {
    const r = d.exec('SELECT * FROM channels WHERE id = ?', [channelId]);
    if (!r[0] || !r[0].values.length) return null;
    const kolom = r[0].columns, nilai = r[0].values[0];
    const ch = {}; kolom.forEach((c, i) => { ch[c] = nilai[i]; });

    const t = d.exec('SELECT * FROM oauth_tokens WHERE channel_id = ? ORDER BY id DESC LIMIT 1', [channelId]);
    let tok = null;
    if (t[0] && t[0].values.length) {
      tok = {}; const brt = t[0].values[0]; t[0].columns.forEach((c, i) => { tok[c] = brt[i]; });
    }
    return { channel: ch, token: tok };
  } catch (_) { return null; }
}

function semuaChannel() {
  const d = db.getDB();
  if (!d) return [];
  try {
    const r = d.exec('SELECT * FROM channels ORDER BY name');
    if (!r[0]) return [];
    return r[0].values.map(v => {
      const o = {}; r[0].columns.forEach((c, i) => { o[c] = v[i]; });
      return o;
    });
  } catch (_) { return []; }
}

// ── Token akses dari refresh token ────────────────────────────────────
//  Memakai modul token.js supaya:
//   • access token diperbarui otomatis (umur 1 jam)
//   • refresh token TIDAK pernah hilang saat pembaruan
//   • hasil pembaruan DISIMPAN ke DB (dipakai bersama live streaming)
async function tokenAkses(channel, tokenLama) {
  const tokenMod = require('./token');
  const hasil = await tokenMod.tokenAkses(channel.id);
  return { accessToken: hasil.accessToken, segar: hasil.segar };
}

// ── Data API: statistik channel ───────────────────────────────────────
async function statistikChannel(accessToken, channelIdYouTube) {
  const bagian = 'snippet,statistics';
  const url = channelIdYouTube
    ? `https://www.googleapis.com/youtube/v3/channels?part=${bagian}&id=${encodeURIComponent(channelIdYouTube)}`
    : `https://www.googleapis.com/youtube/v3/channels?part=${bagian}&mine=true`;
  const j = await ambilJson(url, { Authorization: 'Bearer ' + accessToken });
  const item = (j.items || [])[0];
  if (!item) throw new Error('Channel tidak ditemukan di akun Google ini');
  return {
    id: item.id,
    nama: (item.snippet && item.snippet.title) || '',
    thumbnail: (item.snippet && item.snippet.thumbnails && item.snippet.thumbnails.default
      ? item.snippet.thumbnails.default.url : ''),
    subscriber: Number((item.statistics && item.statistics.subscriberCount) || 0),
    subscriberTersembunyi: !!(item.statistics && item.statistics.hiddenSubscriberCount),
    video: Number((item.statistics && item.statistics.videoCount) || 0),
    dilihatTotal: Number((item.statistics && item.statistics.viewCount) || 0)
  };
}

// ── Analytics API v2: rentang hari terakhir ───────────────────────────
function tanggal(hariLalu) {
  const d = new Date(Date.now() - hariLalu * 86400000);
  return d.toISOString().slice(0, 10);
}

async function laporanAnalytic(accessToken, channelIdYouTube, hari = 2) {
  const mulai = tanggal(hari);
  const akhir = tanggal(0);
  const metrik = [
    'views', 'estimatedMinutesWatched', 'averageViewDuration',
    'subscribersGained', 'subscribersLost', 'likes', 'comments', 'shares'
  ].join(',');
  const url = `https://youtubeanalytics.googleapis.com/v2/reports` +
    `?ids=channel%3D%3D${encodeURIComponent(channelIdYouTube)}` +
    `&startDate=${mulai}&endDate=${akhir}` +
    `&metrics=${encodeURIComponent(metrik)}`;

  const j = await ambilJson(url, { Authorization: 'Bearer ' + accessToken });
  const kepala = (j.columnHeaders || []).map(h => h.name);
  const baris = (j.rows || [])[0] || [];
  const o = {};
  kepala.forEach((n, i) => { o[n] = baris[i]; });

  return {
    mulai, akhir,
    dilihat: Number(o.views || 0),
    ditontonJam: Math.round(Number(o.estimatedMinutesWatched || 0) / 60 * 10) / 10,
    durasiRataDetik: Math.round(Number(o.averageViewDuration || 0)),
    subscriberNaik: Number(o.subscribersGained || 0),
    subscriberTurun: Number(o.subscribersLost || 0),
    subscriberDelta: Number(o.subscribersGained || 0) - Number(o.subscribersLost || 0),
    suka: Number(o.likes || 0),
    komentar: Number(o.comments || 0),
    bagikan: Number(o.shares || 0)
  };
}

// ── Tarik analytic satu channel ───────────────────────────────────────
//  Jendela data: 48 JAM terakhir (permintaan user: kolom VIEW 48H &
//  JAM TAYANG). Jendela pendek juga menghemat kuota API supaya token awet.
const JENDELA_JAM_HARI = 2;

async function tarikChannel(channelId, opsi = {}) {
  const hari = Number(opsi.hari || JENDELA_JAM_HARI);
  const k = kredensialChannel(channelId);
  if (!k) throw new Error('Channel tidak ditemukan: ' + channelId);
  const nama = k.channel.name || channelId;

  logbuf.info('analytic', `Menarik analytic: ${nama} (${hari} hari terakhir)`);

  const { accessToken } = await tokenAkses(k.channel, k.token);
  const stat = await statistikChannel(accessToken, k.channel.youtube_channel_id || k.token.youtube_channel_id || '');
  catatKuota(channelId, 'channels.list');

  let laporan = null, galatAnalytic = '';
  try {
    laporan = await laporanAnalytic(accessToken, stat.id, hari);
    catatKuota(channelId, 'analytics.reports');
  } catch (e) {
    // Sering terjadi kalau scope yt-analytics.readonly belum disetujui
    galatAnalytic = e.message;
    logbuf.ingat('analytic', `Analytics API gagal untuk ${nama}: ${e.message}`);
  }

  const hasil = {
    channelId,
    nama,
    channelIdYouTube: stat.id,
    thumbnail: stat.thumbnail,
    subscriber: stat.subscriber,
    subscriberTersembunyi: stat.subscriberTersembunyi,
    video: stat.video,
    dilihatTotal: stat.dilihatTotal,
    // Dua angka utama yang ditampilkan tabel Analytic
    dilihat48j: laporan ? laporan.dilihat : 0,
    jamTayang: laporan ? laporan.ditontonJam : 0,
    hari,
    galatAnalytic,
    laporan
  };

  // Simpan ke cache DB
  try {
    const d = db.getDB();
    const tgl = new Date().toISOString().slice(0, 10);
    d.run('DELETE FROM analytic_snapshot WHERE channel_id = ? AND tanggal = ?', [channelId, tgl]);
    d.run(`INSERT INTO analytic_snapshot
      (profil, channel_id, tanggal, dilihat, ditonton_jam, subscriber, subscriber_delta, video, pendapatan, sumber, dilihat_48j, jam_tayang)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [k.channel.name || '', channelId, tgl,
        laporan ? laporan.dilihat : 0,
        laporan ? laporan.ditontonJam : 0,
        stat.subscriber,
        laporan ? laporan.subscriberDelta : 0,
        stat.video, 0, laporan ? 'youtube-analytics' : 'youtube-data',
        laporan ? laporan.dilihat : 0,
        laporan ? laporan.ditontonJam : 0]);
    db.saveDB();
  } catch (e) {
    logbuf.ingat('analytic', 'Gagal menyimpan cache analytic: ' + e.message);
  }

  logbuf.sukses('analytic', `Analytic ${nama} selesai`, laporan
    ? `${laporan.dilihat} tayangan 48 jam • ${laporan.ditontonJam} jam tayang • ${stat.subscriber} subscriber`
    : 'hanya statistik channel');

  return hasil;
}

/** Catat pemakaian kuota tanpa boleh menggagalkan alur utama. */
function catatKuota(channelId, jenis) {
  try { require('./kredensial').catat(channelId, jenis); } catch (_) {}
}

// ── Tarik semua channel sekaligus ─────────────────────────────────────
async function tarikSemua(opsi = {}) {
  const daftar = semuaChannel();
  if (!daftar.length) {
    return { total: 0, berhasil: 0, gagal: 0, hasil: [], pesan: 'Belum ada channel yang ditambahkan' };
  }
  logbuf.info('analytic', `Menarik analytic ${daftar.length} channel…`);
  const hasil = [];
  for (const ch of daftar) {
    try {
      const h = await tarikChannel(ch.id, opsi);
      hasil.push({ ok: true, ...h });
    } catch (e) {
      logbuf.galat('analytic', `Gagal menarik analytic ${ch.name}: ${e.message}`);
      hasil.push({ ok: false, channelId: ch.id, nama: ch.name, galat: e.message });
    }
  }
  const berhasil = hasil.filter(h => h.ok).length;
  const ringkas = {
    total: daftar.length, berhasil, gagal: daftar.length - berhasil,
    hasil,
    jumlahDilihat: hasil.reduce((a, h) => a + (h.ok && h.laporan ? h.laporan.dilihat : 0), 0),
    jumlahJam: Math.round(hasil.reduce((a, h) => a + (h.ok && h.laporan ? h.laporan.ditontonJam : 0), 0) * 10) / 10,
    jumlahSubscriber: hasil.reduce((a, h) => a + (h.ok ? h.subscriber : 0), 0),
    subscriberDelta: hasil.reduce((a, h) => a + (h.ok && h.laporan ? h.laporan.subscriberDelta : 0), 0)
  };
  logbuf.sukses('analytic', `Analytic selesai: ${berhasil}/${daftar.length} channel berhasil`);
  return ringkas;
}

// ── Ringkasan cepat dari cache (tanpa internet) ───────────────────────
function dariCache() {
  const d = db.getDB();
  if (!d) return { ada: false, channel: [] };
  try {
    const r = d.exec(`SELECT * FROM analytic_snapshot
      WHERE tanggal = (SELECT MAX(tanggal) FROM analytic_snapshot) ORDER BY subscriber DESC`);
    if (!r[0]) return { ada: false, channel: [] };
    const baris = r[0].values.map(v => {
      const o = {}; r[0].columns.forEach((c, i) => { o[c] = v[i]; });
      return o;
    });
    // Kolom tabel Analytic: VIEW 48H, JAM TAYANG, SUBSCRIBE.
    // Baris lama (sebelum kolom 48 jam ada) memakai `dilihat` sebagai cadangan
    // supaya tabel tidak menampilkan 0 yang menyesatkan.
    const channel = baris.map(b => ({
      channel_id: b.channel_id,
      profil: b.profil,
      tanggal: b.tanggal,
      nama: b.profil || b.channel_id,
      dilihat_48j: Number(b.dilihat_48j != null && b.dilihat_48j !== 0 ? b.dilihat_48j : (b.dilihat || 0)),
      jam_tayang: Number(b.jam_tayang != null && b.jam_tayang !== 0 ? b.jam_tayang : (b.ditonton_jam || 0)),
      subscriber: Number(b.subscriber || 0),
      subscriber_delta: Number(b.subscriber_delta || 0),
      video: Number(b.video || 0),
      sumber: b.sumber || ''
    }));
    return {
      ada: channel.length > 0,
      tanggal: baris.length ? baris[0].tanggal : '',
      channel,
      jumlahDilihat48j: channel.reduce((a, b) => a + b.dilihat_48j, 0),
      jumlahJamTayang: Math.round(channel.reduce((a, b) => a + b.jam_tayang, 0) * 10) / 10,
      jumlahSubscriber: channel.reduce((a, b) => a + b.subscriber, 0)
    };
  } catch (_) { return { ada: false, channel: [] }; }
}

// ── Penjadwal harian 00:00 WIB (agar token awet) ──────────────────────
//  WIB = UTC+7, jadi 00:00 WIB = 17:00 UTC hari sebelumnya.
const OFFSET_WIB_JAM = 7;

/** Milidetik sampai pukul 00:00 WIB berikutnya. */
function msSampaiTengahMalamWIB(sekarang = new Date()) {
  const sekarangWIB = new Date(sekarang.getTime() + OFFSET_WIB_JAM * 3600000);
  const besokWIB = Date.UTC(
    sekarangWIB.getUTCFullYear(), sekarangWIB.getUTCMonth(), sekarangWIB.getUTCDate() + 1, 0, 0, 0, 0);
  const besokUTC = besokWIB - OFFSET_WIB_JAM * 3600000;
  return Math.max(1000, besokUTC - sekarang.getTime());
}

// ── Tabel per-channel: VIEW 48H · JAM TAYANG · SUBSCRIBE ──────────────
//  Permintaan user: "untuk di analytic tidak perlu ada Total Dilihat ...
//  langsung data per channel saja dan kolomnya ada VIEW 48H, JAM TAYANG,
//  SUBSCRIBE". Jadi tidak ada lagi kartu ringkasan gabungan — yang
//  dikirim hanya baris per channel.
function perChannel() {
  const cache = dariCache();
  const daftar = semuaChannel();

  // Gabungkan: channel yang terdaftar di app + angka cache terbaru
  const perId = new Map();
  for (const b of (cache.channel || [])) perId.set(b.channel_id, b);

  const baris = daftar.map(ch => {
    const c = perId.get(ch.id);
    return {
      channel_id: ch.id,
      nama: ch.name || ch.id,
      profil: (c && c.profil) || '',
      channel_youtube_id: ch.youtube_channel_id || '',
      channel_youtube_nama: ch.youtube_channel_name || '',
      // Tiga kolom tabel
      view_48j: c ? Number(c.dilihat_48j || 0) : 0,
      jam_tayang: c ? Number(c.jam_tayang || 0) : 0,
      subscribe: c ? Number(c.subscriber || 0) : Number(ch.subscriber_count || 0),
      subscriber_delta: c ? Number(c.subscriber_delta || 0) : 0,
      video: c ? Number(c.video || 0) : Number(ch.video_count || 0),
      thumbnail: ch.thumbnail || '',
      tanggal: c ? c.tanggal : '',
      sumber: c ? c.sumber : '',
      punyaData: !!c
    };
  });

  // Channel di cache yang sudah dihapus dari app tetap ditampilkan
  // (biar datanya tidak hilang begitu saja dari pandangan)
  const idAda = new Set(daftar.map(d => d.id));
  for (const b of (cache.channel || [])) {
    if (idAda.has(b.channel_id)) continue;
    baris.push({
      channel_id: b.channel_id, nama: b.nama || b.profil || b.channel_id,
      profil: b.profil || '', channel_youtube_id: '', channel_youtube_nama: '',
      view_48j: Number(b.dilihat_48j || 0), jam_tayang: Number(b.jam_tayang || 0),
      subscribe: Number(b.subscriber || 0), subscriber_delta: Number(b.subscriber_delta || 0),
      video: Number(b.video || 0), thumbnail: '', tanggal: b.tanggal || '',
      sumber: b.sumber || '', punyaData: true, channelDihapus: true
    });
  }

  baris.sort((a, b) => b.view_48j - a.view_48j || String(a.nama).localeCompare(String(b.nama)));

  return {
    channel: baris,
    total: baris.length,
    tanggalCache: cache.tanggal || '',
    jadwal: jadwalInfo()
  };
}

// ── Jadwal refresh harian (00:00 WIB) ─────────────────────────────────
//  Alasan: "refresh data analytic setiap hari jam 00.00 WIB agar token
//  awet". Menarik analytic terlalu sering membuat access token cepat
//  kedaluwarsa dan kuota API habis.
function jadwalInfo() {
  const d = db.getDB();
  let jamWib = '00:00', aktif = true, terakhir = '', hasilTerakhir = '';
  try {
    const r = d ? d.exec('SELECT * FROM analytic_jadwal WHERE id = 1') : [];
    if (r && r[0] && r[0].values.length) {
      const o = {}; r[0].columns.forEach((c, i) => { o[c] = r[0].values[0][i]; });
      jamWib = o.jam_wib || '00:00';
      aktif = Number(o.aktif) !== 0;
      terakhir = o.terakhir || '';
      hasilTerakhir = o.hasil || '';
    }
  } catch (_) {}
  const ms = msSampaiTengahMalamWIB();
  return {
    jamWib, aktif, terakhir, hasilTerakhir,
    berikutnyaDalamMenit: Math.round(ms / 60000),
    berikutnyaDalamJam: Math.round(ms / 3600000 * 10) / 10
  };
}

function aturJadwal({ jamWib, aktif } = {}) {
  const d = db.getDB();
  if (!d) throw new Error('Database belum siap');
  const jam = jamWib !== undefined ? String(jamWib).trim() : undefined;
  if (jam !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(jam)) {
    throw new Error('Format jam harus HH:MM (24 jam), mis. 00:00');
  }
  if (jam !== undefined) d.run('UPDATE analytic_jadwal SET jam_wib = ? WHERE id = 1', [jam]);
  if (aktif !== undefined) d.run('UPDATE analytic_jadwal SET aktif = ? WHERE id = 1', [aktif ? 1 : 0]);
  db.saveDB();
  logbuf.info('analytic', `Jadwal refresh analytic: ${jam || '(tetap)'} WIB, ${aktif === undefined ? '(tetap)' : (aktif ? 'aktif' : 'nonaktif')}`);
  return jadwalInfo();
}

/** Tandai bahwa refresh harian sudah dijalankan. */
function tandaiJalan(hasil) {
  const d = db.getDB();
  if (!d) return;
  try {
    const ringkas = hasil
      ? `${hasil.berhasil || 0}/${hasil.total || 0} channel`
      : 'selesai';
    d.run('UPDATE analytic_jadwal SET terakhir = ?, hasil = ? WHERE id = 1',
      [new Date().toISOString(), ringkas]);
    db.saveDB();
  } catch (_) {}
}

/** Refresh semua channel (dipakai tombol manual & penjadwal harian). */
async function refreshSemua(opsi = {}) {
  const hasil = await tarikSemua(opsi);
  tandaiJalan(hasil);
  return hasil;
}

module.exports = {
  tarikChannel, tarikSemua, dariCache, semuaChannel,
  statistikChannel, laporanAnalytic, kredensialChannel,
  msSampaiTengahMalamWIB, JENDELA_JAM_HARI,
  // Baru: tabel per-channel + jadwal harian 00:00 WIB
  perChannel, jadwalInfo, aturJadwal, refreshSemua, tandaiJalan
};
