'use strict';
// ═══════════════════════════════════════════════════════════════
//  Pemantau beban sistem: CPU, RAM, Disk
//  Dipakai menu Dasbor (indikator realtime).
//
//  CATATAN PENTING (cara hitung CPU):
//  os.cpus() memberi waktu kumulatif sejak boot, bukan persen sesaat.
//  Jadi kita simpan cuplikan terakhir di memori, lalu hitung SELISIH
//  antar dua panggilan. Panggilan pertama belum punya pembanding →
//  pakai load average sebagai perkiraan, dan tandai `perkiraan: true`
//  supaya UI tidak menampilkan angka palsu seolah presisi.
// ═══════════════════════════════════════════════════════════════

const os = require('os');
const fs = require('fs');

let cuplikanLalu = null;   // { waktu, total, idle }

function bacaWaktuCpu() {
  let total = 0, idle = 0;
  for (const c of os.cpus()) {
    for (const k of Object.keys(c.times)) total += c.times[k];
    idle += c.times.idle;
  }
  return { total, idle };
}

function persenCpu() {
  const kini = bacaWaktuCpu();
  const waktu = Date.now();
  const inti = os.cpus().length || 1;

  if (cuplikanLalu) {
    const dTotal = kini.total - cuplikanLalu.total;
    const dIdle = kini.idle - cuplikanLalu.idle;
    // Butuh selisih cukup besar agar angka tidak melompat-lompat
    if (dTotal > 0 && dTotal >= inti * 20) {
      cuplikanLalu = { ...kini, waktu };
      return { persen: Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100))), perkiraan: false };
    }
  }

  // Pertama kali (atau selisih terlalu kecil): perkirakan dari load average
  cuplikanLalu = { ...kini, waktu };
  const load = os.loadavg()[0] || 0;
  return { persen: Math.max(0, Math.min(100, Math.round((load / inti) * 100))), perkiraan: true };
}

function infoRam() {
  const total = os.totalmem();
  const bebas = os.freemem();
  const terpakai = total - bebas;
  return {
    total, bebas, terpakai,
    totalGB: +(total / 1073741824).toFixed(2),
    terpakaiGB: +(terpakai / 1073741824).toFixed(2),
    bebasGB: +(bebas / 1073741824).toFixed(2),
    persen: total ? Math.round((terpakai / total) * 100) : 0
  };
}

// Disk: fs.statfsSync ada sejak Node 18.15 — pakai bila tersedia,
// kalau tidak jatuh ke `df -k` (Linux/macOS) atau wmic (Windows).
function infoDisk(folder) {
  const titik = folder || process.cwd();
  try {
    if (typeof fs.statfsSync === 'function') {
      const s = fs.statfsSync(titik);
      const blok = Number(s.bsize || s.frsize || 4096);
      const total = Number(s.blocks) * blok;
      const bebas = Number(s.bavail !== undefined ? s.bavail : s.bfree) * blok;
      const terpakai = total - bebas;
      return {
        titik, total, bebas, terpakai,
        totalGB: +(total / 1073741824).toFixed(2),
        terpakaiGB: +(terpakai / 1073741824).toFixed(2),
        bebasGB: +(bebas / 1073741824).toFixed(2),
        persen: total ? Math.round((terpakai / total) * 100) : 0,
        sumber: 'statfs'
      };
    }
  } catch (_) { /* lanjut ke cadangan */ }

  // Cadangan: jalankan `df`
  try {
    const { execFileSync } = require('child_process');
    const keluar = execFileSync(process.platform === 'win32' ? 'wmic' : 'df',
      process.platform === 'win32'
        ? ['logicaldisk', 'get', 'size,freespace,caption']
        : ['-k', titik],
      { encoding: 'utf8', timeout: 5000 });
    if (process.platform === 'win32') {
      const baris = keluar.split('\n').map(b => b.trim()).filter(b => /^\d/.test(b));
      if (baris[0]) {
        const [totalKB, bebasKB] = baris[0].split(/\s+/).map(Number);
        const total = totalKB * 1024, bebas = bebasKB * 1024;
        return {
          titik, total, bebas, terpakai: total - bebas,
          totalGB: +(total / 1073741824).toFixed(2),
          terpakaiGB: +((total - bebas) / 1073741824).toFixed(2),
          bebasGB: +(bebas / 1073741824).toFixed(2),
          persen: total ? Math.round(((total - bebas) / total) * 100) : 0,
          sumber: 'wmic'
        };
      }
    } else {
      const baris = keluar.trim().split('\n').filter(b => b.trim())[1];
      if (baris) {
        const k = baris.split(/\s+/);
        const total = Number(k[1]) * 1024;
        const bebas = Number(k[3]) * 1024;
        return {
          titik, total, bebas, terpakai: total - bebas,
          totalGB: +(total / 1073741824).toFixed(2),
          terpakaiGB: +((total - bebas) / 1073741824).toFixed(2),
          bebasGB: +(bebas / 1073741824).toFixed(2),
          persen: total ? Math.round(((total - bebas) / total) * 100) : 0,
          sumber: 'df'
        };
      }
    }
  } catch (_) { /* tidak tersedia */ }

  return { titik, total: 0, bebas: 0, terpakai: 0, totalGB: 0, terpakaiGB: 0, bebasGB: 0, persen: 0, sumber: 'tidak-tersedia' };
}

function snapshot(folderDisk) {
  const cpu = persenCpu();
  const inti = os.cpus().length || 1;
  const muat = os.loadavg ? os.loadavg() : [0, 0, 0];
  return {
    waktu: new Date().toISOString(),
    cpu: {
      persen: cpu.persen,
      perkiraan: cpu.perkiraan,
      inti,
      model: (os.cpus()[0] && os.cpus()[0].model) || 'CPU',
      load1: +(muat[0] || 0).toFixed(2),
      load5: +(muat[1] || 0).toFixed(2),
      load15: +(muat[2] || 0).toFixed(2),
      uptimeJam: +(os.uptime() / 3600).toFixed(1)
    },
    ram: infoRam(),
    disk: infoDisk(folderDisk),
    platform: os.platform(),
    proses: {
      memoriMB: +(process.memoryUsage().rss / 1048576).toFixed(1),
      uptimeJam: +(process.uptime() / 3600).toFixed(2)
    }
  };
}

module.exports = { snapshot, persenCpu, infoRam, infoDisk };
