// ═══════════════════════════════════════════════════════════
//  YTmads Studio — LOG APLIKASI
//
//  Log mulai terekam SEJAK aplikasi dibuka (bukan sejak
//  streaming dimulai), sehingga halaman "Logs App" langsung
//  berisi riwayat lengkap: server, lisensi, Chrome, FFmpeg, dll.
//
//  • simpan di memori (cincin 3000 baris) untuk tampilan cepat
//  • tulis juga ke  <folder aplikasi>/logs/studio-YYYY-MM-DD.log
// ═══════════════════════════════════════════════════════════
'use strict';

const fs = require('fs');
const path = require('path');

const BATAS = 3000;
const baris = [];
let akarPortable = process.cwd();
let aliran = null;
let namaBerkas = null;
let urut = 0;
let pendengar = [];

function setAkar(a) {
  if (a) akarPortable = path.resolve(a);
  bukaBerkas();
}

function folderLog() {
  const d = path.join(akarPortable, 'logs');
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  return d;
}

function bukaBerkas() {
  try {
    const tgl = new Date().toISOString().slice(0, 10);
    namaBerkas = path.join(folderLog(), `studio-${tgl}.log`);
    aliran = fs.createWriteStream(namaBerkas, { flags: 'a' });
  } catch (_) { aliran = null; }
}

function capWaktu() {
  const d = new Date();
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function tulis(level, sumber, pesan, detail) {
  const entri = {
    id: ++urut,
    waktu: capWaktu(),
    iso: new Date().toISOString(),
    level: String(level || 'info').toLowerCase(),
    sumber: String(sumber || 'app'),
    pesan: String(pesan == null ? '' : pesan),
    detail: detail ? String(detail) : ''
  };
  baris.push(entri);
  if (baris.length > BATAS) baris.splice(0, baris.length - BATAS);

  try {
    if (!aliran) bukaBerkas();
    if (aliran) {
      aliran.write(`${entri.iso} [${entri.level.toUpperCase()}] [${entri.sumber}] ${entri.pesan}` +
        (entri.detail ? ` | ${entri.detail}` : '') + '\n');
    }
  } catch (_) {}

  for (const fn of pendengar) { try { fn(entri); } catch (_) {} }
  return entri;
}

const info = (s, p, d) => tulis('info', s, p, d);
const sukses = (s, p, d) => tulis('sukses', s, p, d);
const ingat = (s, p, d) => tulis('peringatan', s, p, d);
const galat = (s, p, d) => tulis('error', s, p, d);

function daftar(opsi = {}) {
  let hasil = baris.slice();
  if (opsi.level && opsi.level !== 'semua') {
    const L = String(opsi.level).toLowerCase();
    hasil = hasil.filter(b => b.level === L);
  }
  if (opsi.cari) {
    const q = String(opsi.cari).toLowerCase();
    hasil = hasil.filter(b => (b.pesan + ' ' + b.sumber + ' ' + b.detail).toLowerCase().includes(q));
  }
  if (opsi.sejak) {
    const id = Number(opsi.sejak);
    if (id) hasil = hasil.filter(b => b.id > id);
  }
  const batas = Number(opsi.batas) || 400;
  const total = hasil.length;
  if (hasil.length > batas) hasil = hasil.slice(-batas);
  return { total, baris: hasil, terakhir: urut };
}

function bersihkan() {
  baris.length = 0;
  return true;
}

function berkasLog() { return namaBerkas; }

function statistik() {
  const s = { total: baris.length, info: 0, sukses: 0, peringatan: 0, error: 0 };
  for (const b of baris) { if (s[b.level] !== undefined) s[b.level]++; }
  s.berkas = namaBerkas;
  s.sejak = baris.length ? baris[0].iso : null;
  return s;
}

// ── Pasang pengait: semua console.* ikut terekam ──────────────────────
function pasangPengait() {
  const asli = { log: console.log.bind(console), error: console.error.bind(console), warn: console.warn.bind(console) };
  console.log = (...a) => { asli.log(...a); tulis('info', 'console', a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); };
  console.error = (...a) => { asli.error(...a); tulis('error', 'console', a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); };
  console.warn = (...a) => { asli.warn(...a); tulis('peringatan', 'console', a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); };

  process.on('uncaughtException', (e) => {
    tulis('error', 'uncaught', e && e.message ? e.message : String(e), e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : '');
    asli.error('uncaughtException:', e);
  });
  process.on('unhandledRejection', (r) => {
    tulis('error', 'promise', r && r.message ? r.message : String(r));
  });
}

module.exports = {
  setAkar, tulis, info, sukses, ingat, galat,
  daftar, bersihkan, berkasLog, statistik, pasangPengait, folderLog
};
