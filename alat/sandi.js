#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════
//  Alat pemulihan kata sandi panel
//
//  Dipakai kalau kata sandi panel lupa. Dijalankan dari terminal VPS
//  (bukan dari browser), jadi hanya bisa oleh orang yang punya akses
//  ke server — itu memang batas keamanan yang diinginkan.
//
//  Cara pakai:
//    node alat/sandi.js lihat          → tampilkan status sandi
//    node alat/sandi.js atur <sandi>   → ganti kata sandi
//    node alat/sandi.js buka           → cabut sandi (panel terbuka)
//
//  Semua perubahan otomatis membatalkan sesi yang sedang aktif.
// ═══════════════════════════════════════════════════════════════
'use strict';

const panel = require('../src/inti/panel');

const perintah = (process.argv[2] || 'lihat').toLowerCase();
const nilai = process.argv[3];

function jam() {
  return new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
}

if (perintah === 'lihat') {
  const k = panel.bacaKonfig();
  console.log('Berkas konfigurasi :', panel.BERKAS_KONFIG);
  console.log('Kata sandi panel   :', panel.adaSandi() ? 'AKTIF (terkunci)' : 'TIDAK ADA (panel terbuka)');
  console.log('Port               :', k.port);
  console.log('Host               :', k.host);
  console.log('Tema bawaan        :', k.tema);
  console.log('Folder unggahan    :', k.folderUnggahan);
} else if (perintah === 'atur') {
  if (!nilai || String(nilai).length < 6) {
    console.error('Sandi minimal 6 karakter. Contoh: node alat/sandi.js atur sandi-baru-saya');
    process.exit(1);
  }
  panel.setSandi(nilai);
  console.log(`[${jam()}] Kata sandi panel diganti. Semua sesi lama otomatis batal.`);
} else if (perintah === 'buka') {
  panel.tulisKonfig({ sandiSidik: null, sandiGaram: null });
  console.log(`[${jam()}] Kata sandi dicabut — panel kembali terbuka tanpa masuk.`);
  console.log('SEGERA atur sandi baru bila server ini bisa diakses dari internet:');
  console.log('  node alat/sandi.js atur <sandi-baru>');
} else {
  console.error('Perintah tidak dikenal:', perintah);
  console.error('Pakai: lihat | atur <sandi> | buka');
  process.exit(1);
}
