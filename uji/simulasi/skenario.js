const H = require('./harness.js');
const { jadwal, live, T, raw } = H;
const path = require('path');
const vid = path.join(__dirname, 'vid.mp4');
const log = (...a) => console.log(T(), ...a);
const abadiList = () => [...live.siaran.values()].filter(s => s.abadi);
const abadiHidup = () => abadiList().filter(s => live.siaranHidup ? live.siaranHidup(s) : ['menyiapkan','menghubungkan','menyambung','live'].includes(s.status));
const MODE = process.argv[3] || 'timing';

(async () => {
  jadwal.pastikanTabel();
  H.setSetting({ liveAbadi: true, berkas: vid, judul: 'ABADI', loop: true });
  // dua jadwal: A mulai di menit berikut, B satu menit setelahnya; durasi tetap 1 menit
  const now = new Date();
  const sisa = 60 - now.getSeconds();
  const menitDepan = new Date(now.getTime() + (sisa < 12 ? sisa + 60 : sisa) * 1000);
  const wibDari = (d) => jadwal.stempelWIB(d);
  const mA = wibDari(menitDepan), mB = wibDari(new Date(menitDepan.getTime() + 60000));
  const waktuA = jadwal.dariWIB(mA).getTime();
  for (const [nama, m] of [['A', mA], ['B', mB]]) {
    jadwal.tambah({ channelId: 'C1', judul: 'JADWAL-' + nama, berkas: vid, mulai: m, durasiMenit: 1, durasiMin: 1, durasiMax: 1, ulangHarian: true, loop: true, jam: m.slice(11, 16) });
  }
  log(`jadwal A=${mA} WIB, B=${mB} WIB (menit berikutnya)`);
  // pantau perubahan status
  const lihat = new Map();
  setInterval(() => {
    for (const s of live.siaran.values()) {
      const k = s.id; const v = `${s.abadi ? 'ABADI' : s.judul} ${s.status}`;
      if (lihat.get(k) !== v) { lihat.set(k, v); log('•', v, s.abadi ? '' : (s.status === 'live' ? `(selisih dari slot: ${((Date.now() - waktuA - (s.judul.endsWith('B') ? 60000 : 0)) / 1000).toFixed(1)}s)` : '')); }
    }
  }, 200).unref();
  jadwal.mulaiJadwal(['C1']);
  log('START ditekan');
  const tunggu = ms => new Promise(r => setTimeout(r, ms));
  await tunggu(Number(process.env.WAIT || 8000));
  log('abadi hidup =', abadiHidup().length, '(harus 1)');
  if (MODE === 'putus') {
    // bunuh ffmpeg abadi → status 'terputus' selama jeda sambung ulang; penjaga dipaksa jalan di jendela itu
    const a = abadiList()[0];
    log('>> rusak tujuan output lalu bunuh ffmpeg abadi (RTMP ditolak, sambung ulang gagal terus: jeda 5,10,20 dtk)');
    a.rtmpUrl = 'rtmp://127.0.0.1:1/live/x'; a.proses.kill('SIGKILL');
    for (let i = 0; i < 50; i++) { jadwal.sinkronLiveAbadi(); await tunggu(1000); }
    log('TOTAL siaran abadi dibuat =', abadiList().length, '(harus 1) · hidup =', abadiHidup().length, ' status =', abadiList().map(x => x.status).join(','));
    await tunggu(500); H.done(); return;
  }
  // timing: tunggu sampai A & B selesai
  const batas = jadwal.dariWIB(mB).getTime() + 60000 + 20000;
  while (Date.now() < batas) await tunggu(500);
  log('RINGKAS AKHIR:');
  for (const s of live.siaran.values()) log('  ', s.abadi ? 'ABADI' : s.judul, 'status=' + s.status, 'mulaiMs→selesai', s.selesai ? ((Date.parse(s.selesai) - s.mulaiMs) / 1000).toFixed(1) + 's' : 'masih jalan');
  log('abadi hidup =', abadiHidup().length, '(harus 1, tidak ikut berhenti)');
  H.done();
})();
