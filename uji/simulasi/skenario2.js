const H = require('./harness.js'); const { jadwal, live, T } = H; const path = require('path');
const vid = path.join(__dirname, 'vid.mp4'); const log = (...a) => console.log(T(), ...a);
const tunggu = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  jadwal.pastikanTabel();
  const now = new Date(); const sisa = 60 - now.getSeconds();
  const m = jadwal.stempelWIB(new Date(now.getTime() + (sisa < 12 ? sisa + 60 : sisa) * 1000));
  const j = jadwal.tambah({ channelId: 'C1', judul: 'J', berkas: vid, mulai: m, durasiMenit: 2, durasiMin: 2, durasiMax: 2, ulangHarian: true, loop: true, jam: m.slice(11, 16) });
  jadwal.mulaiJadwal(['C1']);
  while (![...live.siaran.values()].some(s => s.status === 'live')) await tunggu(300);
  const s = [...live.siaran.values()][0];
  log('jadwal live. Putuskan ffmpeg dengan RTMP ditolak (non-fatal)'); s.rtmpUrl = 'rtmp://127.0.0.1:1/live/x'; s.proses.kill('SIGKILL');
  await tunggu(1500); log('status siaran =', s.status);
  await jadwal.periksaSekarang();
  log('siaranId jadwal masih tercatat? =', !!jadwal.cari(j.id).siaranId, '| hasil =', jadwal.cari(j.id).hasil);
  H.done();
})();
