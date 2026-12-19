// ═══════════════════════════════════════════════════════════════
//  Rute khusus versi WEB
//
//  Berisi hal-hal yang tidak ada di versi desktop:
//    • masuk / keluar panel (kata sandi + cookie sesi)
//    • unggah berkas dari HP / PC  →  tersimpan di folder server
//    • pengaturan tampilan (tema terang / gelap)
//    • info jaringan (alamat yang bisa dibuka dari HP)
//
//  Pendekatan unggah: badan permintaan dikirim APA ADANYA (bukan
//  multipart), nama berkas lewat query. Jadi tidak perlu pustaka
//  tambahan (multer) dan berkas besar mengalir langsung ke disk —
//  hemat memori walau videonya beberapa GB.
// ═══════════════════════════════════════════════════════════════
'use strict';

const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');

const panel = require('../inti/panel');
const aset = require('../inti/aset');
const { getDB } = require('../inti/db');

const router = express.Router();

// Ekstensi yang boleh diunggah (jangan sampai panel ini jadi tempat
// menyimpan berkas apa pun yang bisa dijalankan).
const EKSTENSI_VIDEO = new Set(['.mp4', '.mkv', '.mov', '.avi', '.webm', '.flv', '.m4v',
  '.mpg', '.mpeg', '.ts', '.m2ts', '.wmv', '.3gp', '.ogv']);
const EKSTENSI_GAMBAR = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);
const BATAS_VIDEO = 20 * 1024 * 1024 * 1024;   // 20 GB
const BATAS_GAMBAR = 60 * 1024 * 1024;         // 60 MB (YouTube maks 50 MB)

// ── Folder unggahan ────────────────────────────────────────────
function folderUnggahan() {
  const k = panel.bacaKonfig();
  const nama = k.folderUnggahan || 'unggahan';
  const dir = path.isAbsolute(nama) ? nama : path.join(panel.AKAR, nama);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Bersihkan nama berkas: buang path & karakter aneh.
function namaAman(nama) {
  const dasar = path.basename(String(nama || 'berkas'));
  const bersih = dasar.replace(/[^\w.\- ()]+/g, '_').replace(/\s+/g, ' ').trim();
  return bersih || 'berkas';
}

// Kalau nama sudah dipakai, tambahkan (1), (2), …
function namaUnik(dir, nama) {
  const ext = path.extname(nama);
  const inti = path.basename(nama, ext);
  let calon = nama, i = 1;
  while (fs.existsSync(path.join(dir, calon))) {
    calon = `${inti} (${i})${ext}`;
    i++;
  }
  return calon;
}

// ── Alamat yang bisa dibuka dari HP / PC lain ──────────────────
function alamatJaringan(port) {
  const hasil = [];
  const antarMuka = os.networkInterfaces();
  for (const nama of Object.keys(antarMuka)) {
    for (const ni of antarMuka[nama] || []) {
      if (ni.family !== 'IPv4' || ni.internal) continue;
      hasil.push({ antarMuka: nama, ip: ni.address, url: `http://${ni.address}:${port}` });
    }
  }
  return hasil;
}

// ═══════════ SESI ═══════════
router.get('/sesi', (req, res) => {
  const k = panel.bacaKonfig();
  const perluMasuk = panel.adaSandi();
  const sudahMasuk = !perluMasuk || panel.tokenSah(panel.ambilToken(req));
  res.json({
    ok: true,
    perluMasuk,
    sudahMasuk,
    tema: k.tema || 'gelap',
    versi: require('../../package.json').version,
    username: k.username || 'ponco'
  });
});

router.post('/masuk', (req, res) => {
  if (!panel.adaSandi()) return res.json({ ok: true, sudahMasuk: true });
  const sandi = String((req.body && req.body.sandi) || '');
  if (!sandi) return res.status(400).json({ ok: false, error: 'Kata sandi belum diisi.' });

  if (!panel.cekSandi(sandi)) {
    // Jeda kecil: memperlambat percobaan tebak berulang
    return setTimeout(() => res.status(401).json({ ok: false, error: 'Username atau kata sandi salah.' }), 700);
  }
  panel.pasangCookie(res, panel.buatToken(), req);
  res.json({ ok: true, sudahMasuk: true });
});

router.post('/keluar', (req, res) => {
  panel.putusSesi();          // cabut semua sesi yang beredar
  panel.hapusCookie(res, req);
  res.json({ ok: true });
});

// ═══════════ PENGATURAN ═══════════
router.get('/konfig', (req, res) => {
  const k = panel.bacaKonfig();
  res.json({
    ok: true,
    tema: k.tema || 'gelap',
    port: k.port,
    host: k.host,
    folderUnggahan: folderUnggahan(),
    adaSandi: panel.adaSandi()
  });
});

router.post('/konfig', (req, res) => {
  const b = req.body || {};
  const ubah = {};
  if (b.tema === 'terang' || b.tema === 'gelap') ubah.tema = b.tema;
  if (!Object.keys(ubah).length) return res.status(400).json({ ok: false, error: 'Tidak ada yang diubah.' });
  panel.tulisKonfig(ubah);
  res.json({ ok: true, tema: panel.bacaKonfig().tema });
});

router.post('/sandi', (req, res) => {
  const b = req.body || {};
  const baru = String(b.baru || '');
  if (baru.length < 5) return res.status(400).json({ ok: false, error: 'Kata sandi minimal 5 karakter.' });
  // Kalau sudah ada sandi, wajib menyebut yang lama — supaya orang yang
  // kebetulan memegang sesi terbuka tidak bisa mengganti sandi pemilik.
  if (panel.adaSandi() && !panel.cekSandi(String(b.lama || ''))) {
    return res.status(401).json({ ok: false, error: 'Kata sandi lama salah.' });
  }
  panel.setSandi(baru);
  panel.pasangCookie(res, panel.buatToken(), req);   // sesi sekarang tetap hidup
  res.json({ ok: true });
});

// ═══════════ INFO SISTEM / JARINGAN ═══════════
router.get('/info', (req, res) => {
  const k = panel.bacaKonfig();
  const port = Number(process.env.YTMADS_PORT || k.port || 7610);
  let bebas = null, total = null;
  try {
    const st = fs.statfsSync(panel.AKAR);
    bebas = st.bavail * st.bsize;
    total = st.blocks * st.bsize;
  } catch (_) {}
  res.json({
    ok: true,
    port,
    host: k.host,
    alamat: alamatJaringan(port),
    platform: process.platform,
    node: process.version,
    folderUnggahan: folderUnggahan(),
    disk: { bebas, total },
    waktuServer: new Date().toISOString()
  });
});

// ── Aset Live per channel ─────────────────────────────────────
function namaChannelDariId(channelId) {
  const id = String(channelId || '').trim();
  if (!id) return '';
  try {
    const rs = getDB().exec('SELECT name FROM channels WHERE id = ? LIMIT 1', [id]);
    if (rs.length && rs[0].values.length) return String(rs[0].values[0][0] || '');
  } catch (_) {}
  return '';
}

function kanalLiveDariId(channelId) {
  const nama = namaChannelDariId(channelId);
  if (!nama) throw new Error('Channel tidak ditemukan.');
  return nama;
}

router.get('/live-assets', (req, res) => {
  try {
    const channelId = String(req.query.channelId || '').trim();
    const kanal = kanalLiveDariId(channelId);
    const folder = aset.folderKanalId(channelId, kanal, true);
    const all = aset.daftarAset();
    const hit = (all.kanal || []).find(x => x.nama === path.basename(folder));
    res.json({ ok: true, channelId, channelName: kanal, folder, berkas: hit ? hit.berkas.map(x => ({ ...x, path: path.join(folder, x.nama) })) : [] });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

// ═══════════ UNGGAH BERKAS ═══════════
//  POST /api/web/unggah?nama=video.mp4&jenis=video
//  Badan permintaan = isi berkas (mentah).
router.post('/unggah', (req, res) => {
  const jenis = req.query.jenis === 'gambar' ? 'gambar' : 'video';
  const boleh = jenis === 'gambar' ? EKSTENSI_GAMBAR : EKSTENSI_VIDEO;
  const batas = jenis === 'gambar' ? BATAS_GAMBAR : BATAS_VIDEO;

  const nama = namaAman(req.query.nama);
  const ext = path.extname(nama).toLowerCase();

  if (!boleh.has(ext)) {
    return res.status(400).json({
      ok: false,
      error: `Jenis berkas ${ext || '(tanpa ekstensi)'} tidak diizinkan. ` +
             `Yang boleh: ${[...boleh].join(', ')}`
    });
  }

  const channelId = String(req.query.channelId || '').trim();
  let dir;
  if (channelId) {
    const kanal = kanalLiveDariId(channelId);
    dir = aset.folderKanalId(channelId, kanal, true);
  } else {
    // Endpoint lama tetap dipertahankan untuk halaman Settings, tetapi
    // Live Streaming selalu mengirim channelId sehingga tidak bercampur.
    dir = folderUnggahan();
  }
  const tujuan = path.join(dir, namaUnik(dir, nama));

  // Pastikan tujuan benar-benar di dalam folder unggahan
  if (!path.resolve(tujuan).startsWith(path.resolve(dir) + path.sep)) {
    return res.status(400).json({ ok: false, error: 'Nama berkas tidak sah.' });
  }

  const tulis = fs.createWriteStream(tujuan);
  let diterima = 0, dibatalkan = false;

  const gagal = (pesan) => {
    if (dibatalkan) return;
    dibatalkan = true;
    try { tulis.destroy(); } catch (_) {}
    try { if (fs.existsSync(tujuan)) fs.unlinkSync(tujuan); } catch (_) {}
    if (!res.headersSent) res.status(400).json({ ok: false, error: pesan });
  };

  req.on('data', (potongan) => {
    diterima += potongan.length;
    if (diterima > batas) {
      gagal(`Berkas terlalu besar (maks ${Math.round(batas / 1024 / 1024)} MB).`);
      req.destroy();
    }
  });

  req.on('aborted', () => gagal('Unggahan dibatalkan.'));

  tulis.on('error', (e) => gagal('Gagal menulis berkas: ' + e.message));

  tulis.on('finish', () => {
    if (dibatalkan) return;
    if (!diterima) {
      try { fs.unlinkSync(tujuan); } catch (_) {}
      return res.status(400).json({ ok: false, error: 'Berkas kosong.' });
    }
    res.json({
      ok: true,
      nama: path.basename(tujuan),
      path: tujuan,
      ukuran: diterima,
      jenis
    });
  });

  req.pipe(tulis);
});

// Daftar berkas yang sudah diunggah
router.get('/unggahan', (req, res) => {
  const channelId = String(req.query.channelId || '').trim();
  if (channelId) {
    try {
      const kanal = kanalLiveDariId(channelId);
      const folder = aset.folderKanalId(channelId, kanal, true);
      const all = aset.daftarAset();
      const hit = (all.kanal || []).find(x => x.nama === path.basename(folder));
      return res.json({ ok: true, folder, berkas: hit ? hit.berkas.map(x => ({ ...x, path: path.join(folder, x.nama) })) : [] });
    } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
  }
  const dir = folderUnggahan();
  let isi = [];
  try {
    isi = fs.readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isFile() && !e.name.startsWith('.'))
      .map(e => {
        let ukuran = 0;
        try { ukuran = fs.statSync(path.join(dir, e.name)).size; } catch (_) {}
        return { nama: e.name, path: path.join(dir, e.name), ukuran };
      })
      .sort((a, b) => b.ukuran - a.ukuran);
  } catch (_) {}
  res.json({ ok: true, folder: dir, berkas: isi });
});

router.delete('/unggahan/:nama', (req, res) => {
  let dir;
  try {
    const channelId = String(req.query.channelId || '').trim();
    dir = channelId ? aset.folderKanalId(channelId, kanalLiveDariId(channelId), false) : folderUnggahan();
  } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
  const nama = namaAman(req.params.nama);
  const target = path.join(dir, nama);
  if (!path.resolve(target).startsWith(path.resolve(dir) + path.sep)) {
    return res.status(400).json({ ok: false, error: 'Nama berkas tidak sah.' });
  }
  try {
    if (fs.existsSync(target)) fs.unlinkSync(target);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ═══════════ PUSTAKA ASET (video + thumbnail) ═══════════
//  Tersimpan rapi:  <akar>/aset/<nama channel>/<nama berkas>
//  Sumber unduhan: tautan Google Drive atau tautan langsung.

// Daftar seluruh aset, dikelompokkan per channel
router.get('/aset', (req, res) => {
  try {
    res.json({ ok: true, ...aset.daftarAset() });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Daftar berkas HANYA untuk satu channel (folder aset/<Nama>__<id>/)
router.get('/aset/channel/:id', (req, res) => {
  try {
    const channelId = String(req.params.id || '').trim();
    if (!channelId) return res.status(400).json({ ok: false, error: 'channelId wajib' });
    // Ambil nama channel dari DB
    let nama = '';
    try {
      const db = require('../inti/db');
      const rs = db.getDB().exec('SELECT name FROM channels WHERE id = ? LIMIT 1', [channelId]);
      if (rs.length && rs[0].values.length) nama = String(rs[0].values[0][0] || '');
    } catch (_) {}
    const dir = aset.folderKanalId(channelId, nama, false);
    const fs = require('fs');
    const path = require('path');
    const berkas = [];
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!f.isFile() || f.name.startsWith('.')) continue;
        let ukuran = 0;
        try { ukuran = fs.statSync(path.join(dir, f.name)).size; } catch (_) {}
        berkas.push({
          nama: f.name,
          jenis: aset.jenisBerkas ? aset.jenisBerkas(f.name) : (/\.(mp4|mkv|mov|avi|webm|flv|m4v)$/i.test(f.name) ? 'video' : 'gambar'),
          ukuran
        });
      }
    }
    berkas.sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
    res.json({ ok: true, channelId, folder: path.basename(dir), berkas });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Mulai unduh dari Google Drive (berkas atau folder) → masuk ke folder channel
router.post('/aset/impor', (req, res) => {
  try {
    const hasil = aset.mulaiImpor(req.body || {});
    res.json({ ok: true, ...hasil });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

// Pantau kemajuan unduhan
router.get('/aset/progres/:id', (req, res) => {
  const p = aset.progres(req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'Pekerjaan tidak ditemukan.' });
  res.json({ ok: true, ...p });
});

// Unduh satu berkas aset ke PC / HP
router.get('/aset/unduh/:kanal/:nama', (req, res) => {
  let target;
  try {
    target = aset.jalurBerkas(req.params.kanal, req.params.nama);
  } catch (e) {
    return res.status(404).json({ ok: false, error: e.message });
  }
  res.download(target, path.basename(target), (e) => {
    if (e && !res.headersSent) res.status(500).end();
  });
});

// Unduh seluruh isi satu channel sebagai satu berkas ZIP
router.get('/aset/kanal/:kanal/zip', (req, res) => {
  const nama = aset.namaKanalAman(req.params.kanal);
  const dir = nama ? path.join(aset.akarAset(), nama) : '';
  if (!nama || !fs.existsSync(dir)) {
    return res.status(404).json({ ok: false, error: 'Channel tidak ditemukan.' });
  }

  const berkas = fs.readdirSync(dir).filter(f => {
    try { return fs.statSync(path.join(dir, f)).isFile(); } catch (_) { return false; }
  });
  if (!berkas.length) {
    return res.status(404).json({ ok: false, error: 'Channel ini belum punya berkas.' });
  }

  const namaZip = path.basename(dir) + '.zip';
  const tmp = path.join(os.tmpdir(), 'aset-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) + '.zip');

  const { execFile } = require('child_process');
  execFile('zip', ['-q', '-j', tmp, ...berkas], { cwd: dir }, (e) => {
    if (e) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
      if (!res.headersSent) res.status(500).json({ ok: false, error: 'Gagal membuat ZIP: ' + e.message });
      return;
    }
    res.download(tmp, namaZip, () => {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    });
  });
});

// Hapus satu berkas aset
router.delete('/aset/berkas/:kanal/:nama', (req, res) => {
  try {
    res.json({ ok: true, ...aset.hapusBerkas(req.params.kanal, req.params.nama) });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

// Hapus seluruh aset satu channel (folder ikut terhapus)
router.delete('/aset/kanal/:kanal', (req, res) => {
  try {
    res.json({ ok: true, ...aset.hapusKanal(req.params.kanal) });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

module.exports = router;
