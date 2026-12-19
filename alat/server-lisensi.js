#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════
//  Alat server lisensi
//
//  Alamat server lisensi TIDAK ditanam di kode. Tanpa diatur, aplikasi
//  menerima kunci apa pun yang berformat benar (mode offline 365 hari) —
//  jadi gerbang lisensi praktis tidak berfungsi.
//
//  Aturlah bila Anda MENERBITKAN lisensi sendiri:
//    node alat/server-lisensi.js lihat
//    node alat/server-lisensi.js atur https://lisensi.domainanda.com
//    node alat/server-lisensi.js uji
//    node alat/server-lisensi.js hapus
//
//  Nilai disimpan di config.json (di luar repo) atau lewat variabel
//  lingkungan YTMADS_LICENSE_SERVER (lebih diutamakan).
// ═══════════════════════════════════════════════════════════════
'use strict';

const https = require('https');
const http = require('http');
const { URL } = require('url');
const panel = require('../src/inti/panel');
const lisensi = require('../src/inti/license');

const perintah = (process.argv[2] || 'lihat').toLowerCase();
const nilai = process.argv[3];

function jam() {
  return new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
}

function ambil(url, timeout = 12000) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('Alamat tidak sah: ' + url)); }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(url, { timeout }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('timeout', () => { req.destroy(new Error('Waktu habis (' + timeout + ' ms)')); });
    req.on('error', reject);
  });
}

if (perintah === 'lihat') {
  const k = panel.bacaKonfig();
  const env = process.env.YTMADS_LICENSE_SERVER || '';
  const dariKonfig = k.serverLisensi || '';
  const akhir = lisensi.serverLisensi();
  console.log('Berkas konfigurasi   :', panel.BERKAS_KONFIG);
  console.log('Dari config.json     :', dariKonfig || '(belum diatur)');
  console.log('Dari lingkungan      :', env || '(tidak ada)');
  console.log('DIPAKAI SEKARANG     :', akhir || '(kosong)');
  console.log('');
  if (!akhir) {
    console.log('PERINGATAN: server lisensi belum diatur.');
    console.log('  → Aplikasi menerima kunci apa pun yang berformat YTMA-XXXX-XXXX-XXXX-XXXX');
    console.log('    (mode offline, 365 hari). Gerbang lisensi TIDAK berfungsi.');
    console.log('  → Atur dengan: node alat/server-lisensi.js atur https://lisensi.domainanda.com');
  } else {
    console.log('Gerbang lisensi aktif: kunci diverifikasi ke server di atas.');
  }
} else if (perintah === 'atur') {
  if (!nilai) {
    console.error('Alamat wajib diisi. Contoh:');
    console.error('  node alat/server-lisensi.js atur https://lisensi.domainanda.com');
    process.exit(1);
  }
  let u;
  try { u = new URL(nilai); } catch (e) {
    console.error('Alamat tidak sah:', nilai);
    console.error('Harus lengkap dengan http:// atau https://');
    process.exit(1);
  }
  const bersih = nilai.replace(/\/+$/, '');
  panel.tulisKonfig({ serverLisensi: bersih });
  console.log(`[${jam()}] Server lisensi disimpan: ${bersih}`);
  console.log('  (kunci "serverLisensi" di config.json — berkas ini tidak ikut repo)');
  if (u.protocol !== 'https:') {
    console.log('  Catatan: alamat http:// dipakai apa adanya. Untuk produksi sebaiknya https://.');
  }
} else if (perintah === 'uji') {
  const dasar = lisensi.serverLisensi();
  if (!dasar) {
    console.error('Server lisensi belum diatur — uji dibatalkan.');
    console.error('  Atur dulu: node alat/server-lisensi.js atur <alamat>');
    process.exit(1);
  }
  const url = dasar + '/admin/licenses/api/verify?key=YTMA-UJI1-UJI2-UJI3-UJI4&device=uji-alat&email=uji%40contoh.id';
  console.log('Menghubungi:', url);
  ambil(url).then((r) => {
    console.log('  HTTP', r.status);
    let j = null;
    try { j = JSON.parse(r.body); } catch (_) {}
    if (j && j.data) {
      console.log('  Jawaban server terbaca. Kunci uji valid =', j.data.valid);
      console.log('  → Server lisensi HIDUP dan menjawab format yang benar.');
      if (j.signature) console.log('  → Tanda tangan (signature) ikut dikirim ✓');
    } else if (r.status === 401 || r.status === 403) {
      console.log('  Gerbang admin server memblokir (401/403).');
      console.log('  → Server hidup, tetapi endpoint verifikasi perlu dibuka untuk publik.');
    } else {
      console.log('  Jawaban tidak dikenali:', r.body.slice(0, 160));
    }
  }).catch((e) => {
    console.error('  GAGAL menghubungi server:', e.message);
    console.error('  → Periksa alamat / DNS / firewall server lisensi Anda.');
    process.exit(1);
  });
} else if (perintah === 'hapus') {
  panel.tulisKonfig({ serverLisensi: '' });
  console.log(`[${jam()}] Server lisensi dihapus dari config.json.`);
  console.log('  PERINGATAN: tanpa server, kunci apa pun berformat benar akan diterima.');
} else {
  console.error('Perintah tidak dikenal:', perintah);
  console.error('Pakai: lihat | atur <alamat> | uji | hapus');
  process.exit(1);
}
