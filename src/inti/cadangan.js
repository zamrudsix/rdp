'use strict';

const db = require('./db');
const logbuf = require('./logbuf');

function kutipIdent(nama) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(nama)) throw new Error('nama tabel/kolom tidak sah');
  return '"' + nama + '"';
}

function daftarTabel(d) {
  const r = d.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  return r?.[0]?.values?.map(v => String(v[0])) || [];
}

function barisDari(hasil) {
  if (!hasil || !hasil[0]) return [];
  return hasil[0].values.map(v => {
    const o = {};
    hasil[0].columns.forEach((c, i) => { o[c] = v[i]; });
    return o;
  });
}

function ekspor() {
  const d = db.getDB();
  const tabel = {};
  const ringkas = {};
  const daftar = daftarTabel(d);
  if (!daftar.length) throw new Error('Database tidak memiliki tabel. Cadangan tidak dibuat.');
  for (const nama of daftar) {
    // Jangan mengubah kegagalan baca menjadi array kosong: itu membuat backup tampak sah padahal kehilangan data.
    const r = d.exec(`SELECT * FROM ${kutipIdent(nama)}`);
    const isi = barisDari(r);
    tabel[nama] = isi;
    ringkas[nama] = isi.length;
  }
  const totalBaris = Object.values(ringkas).reduce((a, b) => a + b, 0);
  if (totalBaris === 0) throw new Error('Semua tabel database kosong. Cadangan dibatalkan agar tidak menyimpan file tanpa data.');
  // Snapshot biner mempertahankan seluruh database persis seperti aslinya.
  // Bagian tabel tetap disertakan untuk kompatibilitas cadangan versi lama.
  const snapshot = Buffer.from(d.export()).toString('base64');
  const paket = {
    jenis: 'ytmads-cadangan',
    versiPaket: 3,
    snapshotDatabase: snapshot,
    aplikasi: 'YTmads Studio',
    dibuat: new Date().toISOString(),
    tabel,
    ringkas,
    totalBaris
  };
  logbuf.info('cadangan', 'Cadangan dibuat: ' + JSON.stringify({ totalBaris, ringkas }));
  return paket;
}

function imporTimpa(paket, { ganti = true } = {}) {
  if (!paket || paket.jenis !== 'ytmads-cadangan' || !paket.tabel || typeof paket.tabel !== 'object' || Array.isArray(paket.tabel)) {
    throw new Error('Berkas bukan cadangan YTmads yang sah atau bagian tabel tidak ada');
  }
  // Versi 3 memulihkan snapshot SQLite utuh, bukan menyalin baris per tabel.
  // Ini wajib agar tabel kredensial/API, token OAuth, kolom baru, indeks,
  // relasi, serta pengaturan yang belum dikenal versi aplikasi ikut terbawa.
  if (paket.snapshotDatabase) {
    const hasil = db.restoreSnapshot(paket.snapshotDatabase);
    logbuf.sukses('cadangan', 'Snapshot database penuh dipulihkan: ' + hasil.tabel + ' tabel');
    return { ok: true, mode: 'snapshot-penuh', tabelDipulihkan: hasil.tabel, totalDipulihkan: Number(paket.totalBaris || 0), dibuat: paket.dibuat || '' };
  }

  const sumber = paket.tabel;
  const namaSumber = Object.keys(sumber).filter(n => Array.isArray(sumber[n]));
  const totalSumber = namaSumber.reduce((sum, n) => sum + sumber[n].length, 0);
  if (!namaSumber.length || totalSumber === 0) {
    throw new Error('Cadangan tidak berisi data. Database tidak diubah.');
  }
  const d = db.getDB();
  const tabelLokal = new Set(daftarTabel(d));
  const valid = namaSumber.filter(n => tabelLokal.has(n));
  if (!valid.length) throw new Error('Tidak ada tabel cadangan yang cocok dengan database aplikasi ini. Database tidak diubah.');

  // Siapkan skema terlebih dahulu agar file lama yang memiliki kolom berbeda tetap dapat dipulihkan.
  const skema = {};
  for (const nama of valid) {
    const info = d.exec(`PRAGMA table_info(${kutipIdent(nama)})`);
    skema[nama] = new Set((info?.[0]?.values || []).map(v => String(v[1])));
  }

  const dipulihkan = {};
  let jumlahPulih = 0;
  d.run('BEGIN');
  try {
    for (const nama of valid) {
      const isi = sumber[nama];
      if (ganti) d.run(`DELETE FROM ${kutipIdent(nama)}`);
      let n = 0;
      for (const baris of isi) {
        if (!baris || typeof baris !== 'object' || Array.isArray(baris)) continue;
        const kolom = Object.keys(baris).filter(k => k !== '__proto__' && k !== 'constructor' && skema[nama].has(k));
        if (!kolom.length) continue;
        const ph = kolom.map(() => '?').join(',');
        const namaKol = kolom.map(kutipIdent).join(',');
        d.run(`INSERT OR REPLACE INTO ${kutipIdent(nama)} (${namaKol}) VALUES (${ph})`, kolom.map(k => baris[k] === undefined ? null : baris[k]));
        n++;
      }
      dipulihkan[nama] = n;
      jumlahPulih += n;
    }
    if (jumlahPulih === 0) throw new Error('Tidak ada baris yang dapat dipulihkan. Perubahan dibatalkan agar data lama tidak hilang.');
    d.run('COMMIT');
  } catch (e) {
    try { d.run('ROLLBACK'); } catch (_) {}
    throw e;
  }
  db.saveDB();
  logbuf.sukses('cadangan', 'Cadangan diimpor: ' + JSON.stringify({ jumlahPulih, dipulihkan }));
  return { ok: true, dipulihkan, totalDipulihkan: jumlahPulih, dibuat: paket.dibuat || '' };
}

// ═══════════════ MODE GABUNG (tambah / perbarui) ═══════════════
//  Cadangan dibaca dari bagian `tabel` (baris per tabel) lalu digabung ke
//  database yang sedang berjalan TANPA menghapus data lokal.
//    tambah   : hanya menambah data baru; yang sudah ada dibiarkan.
//    perbarui : data baru ditambah, data yang sama ditimpa isi cadangan.
//  Channel dianggap "sudah ada" bila id sama ATAU youtube_channel_id sama.
//  Kredensial OAuth dianggap sama bila id sama ATAU client_id sama.
//  Tidak ikut digabung: lisensi, jadwal analytic, log, cache analytics.
const LEWATI_GABUNG = new Set(['license', 'analytic_jadwal', 'stream_logs', 'process_logs', 'analytics_cache']);
// Tabel dengan id otomatis tidak boleh dicocokkan lewat id (id tiap mesin berbeda).
const KUNCI_ALAMI = {
  oauth_tokens: ['channel_id', 'credential_id'],
  videos: ['channel_id', 'file_path'],
  analytic_snapshot: ['channel_id', 'profil', 'tanggal']
};

function infoTabel(d, nama) {
  const r = d.exec(`PRAGMA table_info(${kutipIdent(nama)})`);
  const kol = new Set();
  const pk = [];
  let tipePk = '';
  for (const v of (r?.[0]?.values || [])) { // cid, name, type, notnull, dflt, pk
    kol.add(String(v[1]));
    if (Number(v[5]) > 0) { pk.push([Number(v[5]), String(v[1])]); tipePk = String(v[2]).toUpperCase(); }
  }
  pk.sort((a, b) => a[0] - b[0]);
  const kunciPk = pk.map(x => x[1]);
  return { kol, pk: kunciPk, rowidAlias: kunciPk.length === 1 && tipePk === 'INTEGER' };
}

function adaBaris(d, nama, kunci, baris) {
  const where = kunci.map(k => `${kutipIdent(k)} IS ?`).join(' AND ');
  const r = d.exec(`SELECT 1 FROM ${kutipIdent(nama)} WHERE ${where} LIMIT 1`, kunci.map(k => baris[k] === undefined ? null : baris[k]));
  return !!(r && r[0] && r[0].values && r[0].values.length);
}

function cocokkanIdentitas(d, sumber) {
  const petaCh = {};   // id channel di cadangan -> id channel lokal (hanya yang sudah ada)
  const petaKred = {}; // id kredensial di cadangan -> id kredensial lokal
  const kolomAda = (nama) => daftarTabel(d).includes(nama);
  if (Array.isArray(sumber.channels) && kolomAda('channels')) {
    for (const c of sumber.channels) {
      if (!c || !c.id) continue;
      let lokal = null;
      if (adaBaris(d, 'channels', ['id'], { id: c.id })) lokal = String(c.id);
      else if (c.youtube_channel_id) {
        const r = d.exec("SELECT id FROM channels WHERE youtube_channel_id = ? AND youtube_channel_id <> '' LIMIT 1", [c.youtube_channel_id]);
        if (r?.[0]?.values?.length) lokal = String(r[0].values[0][0]);
      }
      if (lokal) petaCh[c.id] = lokal;
    }
  }
  if (Array.isArray(sumber.oauth_credentials) && kolomAda('oauth_credentials')) {
    for (const k of sumber.oauth_credentials) {
      if (!k || !k.id) continue;
      let lokal = null;
      if (adaBaris(d, 'oauth_credentials', ['id'], { id: k.id })) lokal = String(k.id);
      else if (k.client_id) {
        const r = d.exec("SELECT id FROM oauth_credentials WHERE client_id = ? AND client_id <> '' LIMIT 1", [k.client_id]);
        if (r?.[0]?.values?.length) lokal = String(r[0].values[0][0]);
      }
      if (lokal) petaKred[k.id] = lokal;
    }
  }
  return { petaCh, petaKred };
}

function validasiPaket(paket) {
  if (!paket || paket.jenis !== 'ytmads-cadangan' || !paket.tabel || typeof paket.tabel !== 'object' || Array.isArray(paket.tabel)) {
    throw new Error('Berkas bukan cadangan YTmads yang sah atau bagian tabel tidak ada');
  }
}

// Ringkasan isi cadangan + status tiap channel (baru / sudah ada) sebelum impor.
function pratinjau(paket) {
  validasiPaket(paket);
  const d = db.getDB();
  const { petaCh } = cocokkanIdentitas(d, paket.tabel);
  const channel = (Array.isArray(paket.tabel.channels) ? paket.tabel.channels : []).filter(c => c && c.id).map(c => ({
    id: String(c.id),
    nama: String(c.name || c.youtube_channel_name || c.id),
    status: petaCh[c.id] ? 'sudah-ada' : 'baru'
  }));
  return {
    ok: true,
    dibuat: paket.dibuat || '',
    channel,
    baru: channel.filter(c => c.status === 'baru').length,
    sudahAda: channel.filter(c => c.status === 'sudah-ada').length
  };
}

function gabung(paket, mode) {
  validasiPaket(paket);
  const perbarui = mode === 'perbarui';
  const sumber = paket.tabel;
  const d = db.getDB();
  const lokal = new Set(daftarTabel(d));
  const { petaCh, petaKred } = cocokkanIdentitas(d, sumber);

  const awal = ['oauth_credentials', 'channels'];
  const urut = awal.concat(Object.keys(sumber).filter(n => !awal.includes(n)).sort());
  const ringkas = {};
  let baruTotal = 0, ubahTotal = 0;

  d.run('BEGIN');
  try {
    for (const nama of urut) {
      if (!Array.isArray(sumber[nama]) || LEWATI_GABUNG.has(nama) || !lokal.has(nama)) continue;
      const info = infoTabel(d, nama);
      const st = { baru: 0, diperbarui: 0, dilewati: 0 };
      for (const asli of sumber[nama]) {
        if (!asli || typeof asli !== 'object' || Array.isArray(asli)) continue;
        const b = {};
        for (const k of Object.keys(asli)) {
          if (k === '__proto__' || k === 'constructor' || !info.kol.has(k)) continue;
          b[k] = asli[k] === undefined ? null : asli[k];
        }
        if (!Object.keys(b).length) continue;

        // Channel yang sudah ada: mode tambah membiarkan seluruh datanya; mode perbarui menimpa ke id lokal.
        if (b.channel_id && petaCh[b.channel_id]) {
          if (!perbarui) { st.dilewati++; continue; }
          b.channel_id = petaCh[b.channel_id];
        }
        if (nama === 'channels' && b.id && petaCh[b.id]) b.id = petaCh[b.id];
        if (b.credential_id && petaKred[b.credential_id]) b.credential_id = petaKred[b.credential_id];
        if (nama === 'oauth_credentials' && b.id && petaKred[b.id]) b.id = petaKred[b.id];

        let kunci;
        if (info.rowidAlias) {
          delete b[info.pk[0]];
          const alami = (KUNCI_ALAMI[nama] || []).filter(k => k in b);
          kunci = alami.length ? alami : Object.keys(b);
        } else if (info.pk.length) {
          if (!info.pk.every(k => k in b)) { st.dilewati++; continue; }
          kunci = info.pk;
        } else {
          kunci = Object.keys(b);
        }
        if (!kunci.length) continue;

        try {
          if (adaBaris(d, nama, kunci, b)) {
            const isiUbah = Object.keys(b).filter(k => !kunci.includes(k));
            if (perbarui && isiUbah.length) {
              const where = kunci.map(k => `${kutipIdent(k)} IS ?`).join(' AND ');
              d.run(`UPDATE ${kutipIdent(nama)} SET ${isiUbah.map(k => kutipIdent(k) + ' = ?').join(', ')} WHERE ${where}`,
                isiUbah.map(k => b[k]).concat(kunci.map(k => b[k])));
              st.diperbarui++;
            } else {
              st.dilewati++;
            }
          } else {
            const kol = Object.keys(b);
            d.run(`INSERT INTO ${kutipIdent(nama)} (${kol.map(kutipIdent).join(',')}) VALUES (${kol.map(() => '?').join(',')})`, kol.map(k => b[k]));
            st.baru++;
          }
        } catch (e) {
          // Bentrok batasan unik (mis. satu kredensial hanya boleh milik satu channel): lewati barisnya saja.
          st.dilewati++;
        }
      }
      baruTotal += st.baru; ubahTotal += st.diperbarui;
      if (st.baru || st.diperbarui || st.dilewati) ringkas[nama] = st;
    }
    d.run('COMMIT');
  } catch (e) {
    try { d.run('ROLLBACK'); } catch (_) {}
    throw e;
  }
  db.saveDB();

  const channelBaru = [], channelSudahAda = [];
  for (const c of (Array.isArray(sumber.channels) ? sumber.channels : [])) {
    if (!c || !c.id) continue;
    (petaCh[c.id] ? channelSudahAda : channelBaru).push(String(c.name || c.youtube_channel_name || c.id));
  }
  logbuf.sukses('cadangan', `Cadangan digabung (${mode}): ` + JSON.stringify({ baruTotal, ubahTotal, channelBaru: channelBaru.length, channelSudahAda: channelSudahAda.length }));
  return { ok: true, mode, ringkas, baru: baruTotal, diperbarui: ubahTotal, channelBaru, channelSudahAda, dibuat: paket.dibuat || '' };
}

// mode: 'tambah' | 'perbarui' | 'timpa'. Tanpa mode: perilaku lama (`ganti`) = timpa.
function impor(paket, { ganti = true, mode } = {}) {
  const m = mode || 'timpa';
  if (!['tambah', 'perbarui', 'timpa'].includes(m)) throw new Error('Mode impor tidak dikenal: ' + m);
  try { db.simpanSalinanSebelumImpor(); } catch (e) { logbuf.info('cadangan', 'Salinan pengaman gagal dibuat: ' + e.message); }
  if (m === 'timpa') return { mode: 'timpa', ...imporTimpa(paket, { ganti }) };
  return gabung(paket, m);
}

module.exports = { ekspor, impor, pratinjau, daftarTabel };
