// Uji NYATA: perintah FFmpeg yang dibangun aplikasi (live.js) benar-benar
// bisa membuka berkas sumber DAN mengalirkannya ke RTMP.
//
// Cara pakai (dari akar project — akar project terdeteksi otomatis):
//   node alat/uji-live-ffmpeg.js . "/path/berkas.mp4" copy
//   node alat/uji-live-ffmpeg.js . "/path/berkas.mp4" encode
//
// Kenapa uji ini ada: kegagalan "Error opening input files: Invalid argument"
// TIDAK terlihat dari kode — hanya muncul saat ffmpeg dijalankan. Uji ini
// menjalankan perintah asli hasil bangunArgumen() (bukan salinan) sehingga
// ketidakcocokan opsi antar versi FFmpeg langsung ketahuan.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Akar project = folder induk folder alat/ ini (bisa ditimpa argumen ke-1)
const AKAR = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const BERKAS = process.argv[3];
const MODE = process.argv[4] === 'encode' ? 'encode' : 'copy';
const PORT = 11935 + Math.floor(Math.random() * 40);
const URL = `rtmp://127.0.0.1:${PORT}/live/uji`;
const TERIMA = `/tmp/uji-terima-${MODE}.flv`;

const live = require(path.join(AKAR, 'src/inti/live'));
const ffmpeg = live.getFFmpegPath();
const ffprobe = live.getFFprobePath();

let lulus = 0, gagal = 0;
function cek(nama, ok, info = '') {
  if (ok) { lulus++; console.log(`  [LULUS] ${nama}`); }
  else { gagal++; console.log(`  [GAGAL] ${nama}${info ? ' → ' + info : ''}`); }
}
const tidur = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log(`FFmpeg : ${ffmpeg}`);
  console.log(`Versi  : ${(spawnSync(ffmpeg, ['-version'], { encoding: 'utf8' }).stdout || '').split('\n')[0]}`);
  console.log(`Berkas : ${BERKAS}`);
  console.log(`Mode   : ${MODE}   RTMP: ${URL}\n`);

  const info = await live.periksaSumber(BERKAS);
  console.log(`Sumber : ${info.resolusi || '?'} • ${info.codecVideo || '?'} • bisaCopy=${info.bisaCopy}`);

  // ── 1. Perintah yang dibangun aplikasi ─────────────────────────────
  console.log('\n── 1. bangunArgumen() dari aplikasi ──');
  const { args } = live.bangunArgumen({ berkas: BERKAS, rtmpUrl: URL, mode: MODE, info, loop: true });
  console.log('  ' + args.map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' '));
  cek('tidak ada -thread_queue_size sebelum -i',
    !(args.slice(0, args.indexOf('-i')).includes('-thread_queue_size')));

  // ── 2. Penerima RTMP (meniru sisi YouTube) ─────────────────────────
  console.log('\n── 2. Penerima RTMP menerima aliran ──');
  try { fs.unlinkSync(TERIMA); } catch (_) {}
  const terima = spawn(ffmpeg, ['-nostdin', '-loglevel', 'error', '-listen', '1',
    '-f', 'flv', '-i', URL, '-c', 'copy', '-t', '6', '-y', TERIMA]);
  let errTerima = '';
  terima.stderr.on('data', d => { errTerima += d.toString(); });
  await tidur(1500);

  // ── 3. Pengirim: perintah asli aplikasi ────────────────────────────
  const kirim = spawn(ffmpeg, args);
  let errKirim = '';
  kirim.stderr.on('data', d => { errKirim += d.toString(); });

  const selesai = await new Promise(res => {
    let sudah = false;
    const tamat = (dari) => { if (!sudah) { sudah = true; res(dari); } };
    terima.on('close', () => tamat('terima'));
    kirim.on('close', () => tamat('kirim'));
    setTimeout(() => tamat('waktu'), 40000);
  });
  try { kirim.kill('SIGKILL'); } catch (_) {}
  try { terima.kill('SIGKILL'); } catch (_) {}
  await tidur(400);

  cek('ffmpeg pengirim tidak menolak opsi input',
    !/cannot be applied to input url|Error parsing options for input file/.test(errKirim),
    (errKirim.match(/^.*(cannot be applied|Error parsing).*$/m) || [''])[0].slice(0, 130));
  cek('ffmpeg pengirim tidak gagal membuka input',
    !/Error opening input/.test(errKirim),
    (errKirim.match(/^.*Error opening input.*$/m) || [''])[0].slice(0, 130));
  cek('ffmpeg pengirim tidak mati langsung',
    kirim.exitCode === null || kirim.exitCode === 0 || selesai === 'terima',
    `kode keluar=${kirim.exitCode}`);

  // ── 4. Hasil yang diterima ─────────────────────────────────────────
  console.log('\n── 4. Berkas hasil terima ──');
  const ada = fs.existsSync(TERIMA);
  const ukuran = ada ? fs.statSync(TERIMA).size : 0;
  console.log(`  ${TERIMA} → ${ukuran} byte`);
  // Ambang kecil saja: yang penting ada data mengalir, bukan ukurannya
  // (klip uji pendek & tanpa audio memang kecil). Bukti kuatnya ada di
  // pemeriksaan aliran video/audio di bawah.
  cek('aliran diterima (berkas > 20 KB)', ukuran > 20000, `${ukuran} byte`);
  if (ada && ukuran > 20000) {
    const p = spawnSync(ffprobe, ['-v', 'error', '-show_entries',
      'stream=codec_type,codec_name,width,height', '-of', 'json', TERIMA], { encoding: 'utf8' });
    const st = (JSON.parse(p.stdout || '{}').streams) || [];
    const v = st.find(s => s.codec_type === 'video');
    const a = st.find(s => s.codec_type === 'audio');
    console.log(`  video=${v ? v.codec_name + ' ' + v.width + 'x' + v.height : 'TIDAK ADA'} audio=${a ? a.codec_name : 'TIDAK ADA'}`);
    cek('hasil punya aliran video', !!v);
    // Sumber tanpa audio memang TIDAK boleh punya audio di hasilnya
    // (aplikasi memakai `-an`) — jadi harapannya mengikuti sumber.
    if (info.punyaAudio) cek('hasil punya aliran audio (sumber ber-audio)', !!a);
    else cek('hasil tanpa audio sesuai sumber (sumber memang tanpa audio)', !a);
  }

  if (errKirim.trim()) console.log('\nstderr pengirim (potongan):\n' + errKirim.split('\n').slice(-6).join('\n'));
  if (errTerima.trim()) console.log('\nstderr penerima (potongan):\n' + errTerima.split('\n').slice(-4).join('\n'));

  console.log(`\nHASIL mode ${MODE}: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})().catch(e => { console.log('ERR', e.message); process.exit(2); });
