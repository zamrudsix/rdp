// Uji pengenalan galat mematikan: galat yang PASTI terulang tidak boleh
// memicu sambung ulang (dulu 4x) — cukup sekali lalu berhenti dengan pesan
// yang jelas. Teks uji diambil PERSIS dari log kegagalan nyata user.
const path = require('path');
// Akar project = folder induk folder alat/ ini (bisa ditimpa argumen ke-1)
const AKAR = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const live = require(path.join(AKAR, 'src/inti/live'));

let lulus = 0, gagal = 0;
function cek(nama, ok, info = '') {
  if (ok) { lulus++; console.log(`  [LULUS] ${nama}`); }
  else { gagal++; console.log(`  [GAGAL] ${nama}${info ? ' → ' + info : ''}`); }
}

console.log('── Galat MEMATIKAN (jangan sambung ulang) ──');
const mematikan = [
  // ← persis dari log user 2026-09-25
  'Error opening input files: Invalid argument',
  'Option thread_queue_size (set the maximum number of queued packets per stream on the muxer) cannot be applied to input url /root/ytmads-web/aset/x.mp4 -- you are trying to apply an input option to an output file or vice versa.',
  'Error parsing options for input file /root/ytmads-web/aset/x.mp4.',
  '/root/ytmads-web/aset/Rev _ Play Toys/cars_01.mp4: No such file or directory',
  'Unknown decoder \'h265\'',
];
for (const t of mematikan) cek(`dikenali: "${t.slice(0, 52)}…"`, live.galatMematikan(t));

console.log('\n── Galat SEMENTARA (boleh sambung ulang) ──');
const sementara = [
  'Connection timed out',
  'Server error: 500 Internal Server Error',
  'RTMP_Connect1, handshake failed',
  'Error writing trailer of rtmp://a.rtmp.youtube.com/live2: Broken pipe',
  'av_interleaved_write_frame(): Connection reset by peer',
  '',
];
for (const t of sementara) cek(`TIDAK dikenali: "${t.slice(0, 46) || '(kosong)'}"`, !live.galatMematikan(t));

console.log(`\nHASIL: ${lulus} lulus, ${gagal} gagal`);
process.exit(gagal ? 1 : 0);
