#!/usr/bin/env node
// Impor cadangan .json langsung ke panel yang sedang jalan (tanpa browser/proxy).
// Pakai: node alat/impor-cadangan.js <berkas.json> <sandi-panel> [tambah|perbarui|timpa] [port]
'use strict';
const fs = require('fs');
const [,, berkas, sandi, mode = 'timpa', port = process.env.YTMADS_PORT || '7620'] = process.argv;
if (!berkas || !sandi) { console.log('Pakai: node alat/impor-cadangan.js <berkas.json> <sandi> [tambah|perbarui|timpa] [port]'); process.exit(1); }
(async () => {
  const B = 'http://127.0.0.1:' + port;
  const paket = JSON.parse(fs.readFileSync(berkas, 'utf8'));
  if (paket.jenis !== 'ytmads-cadangan') throw new Error('Bukan berkas cadangan YTmads');
  const m = await fetch(B + '/api/web/masuk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sandi }) });
  if (!m.ok) throw new Error('Login gagal (HTTP ' + m.status + '): sandi salah?');
  const cookie = (m.headers.getSetCookie ? m.headers.getSetCookie() : []).map(c => c.split(';')[0]).join('; ');
  const isi = mode === 'timpa' ? paket : { jenis: paket.jenis, versiPaket: paket.versiPaket, dibuat: paket.dibuat, tabel: paket.tabel };
  const r = await fetch(B + '/api/studio/cadangan/impor', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ paket: isi, mode }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.ok === false) throw new Error(d.error || 'HTTP ' + r.status);
  console.log('Berhasil (' + mode + '):', JSON.stringify(d).slice(0, 400));
  console.log('Muat ulang halaman panel (F5).');
})().catch(e => { console.error('GAGAL:', e.message); process.exit(1); });
