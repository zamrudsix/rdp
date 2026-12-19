// ============================================================
//  YTmads Desktop — Vertical Live (9:16 / Layar HP)
//  Konversi video apa pun -> vertikal 1080x1920 untuk YouTube Live
//  TANPA HP: FFmpeg yang mengerjakan (server/PC jadi "kamera").
// ============================================================
'use strict';

// Ukuran vertikal (tinggi > lebar = 9:16)
const VERTICAL_SIZES = {
  '480x854':  { w: 480,  h: 854,  label: '480x854 — SD Vertical' },
  '720x1280': { w: 720,  h: 1280, label: '720x1280 — HD Vertical' },
  '1080x1920':{ w: 1080, h: 1920, label: '1080x1920 — Full HD Vertical' },
  '1440x2560':{ w: 1440, h: 2560, label: '1440x2560 — 2K Vertical' }
};

// Gaya pengisian layar (persis seperti pilihan di HP)
const VERTICAL_STYLES = {
  blur: { label: 'Blur — video di tengah, latar buram (gaya HP)', default: true },
  crop: { label: 'Crop — penuhi layar, sisi kiri/kanan terpotong' },
  pad:  { label: 'Pad — video utuh, bar hitam atas & bawah' }
};

const DEFAULT_SIZE = '1080x1920';
const DEFAULT_STYLE = 'blur';

// Tinggi > lebar  =>  vertikal
function isVerticalSize(resolution) {
  if (!resolution || typeof resolution !== 'string') return false;
  const m = resolution.trim().match(/^(\d+)\s*x\s*(\d+)$/);
  if (!m) return false;
  return parseInt(m[2], 10) > parseInt(m[1], 10);
}

function parseSize(resolution) {
  const m = String(resolution || '').trim().match(/^(\d+)\s*x\s*(\d+)$/);
  if (!m) return null;
  return { w: parseInt(m[1], 10), h: parseInt(m[2], 10) };
}

function normalizeStyle(style) {
  return Object.prototype.hasOwnProperty.call(VERTICAL_STYLES, style) ? style : DEFAULT_STYLE;
}

function normalizeSize(size) {
  return Object.prototype.hasOwnProperty.call(VERTICAL_SIZES, size) ? size : DEFAULT_SIZE;
}

// ------------------------------------------------------------
//  Filter FFmpeg: ubah video apa pun -> vertikal WxH
//  - video tetap proporsional (tidak gepeng / tidak dipaksa melar)
//  - audio tidak disentuh sama sekali
// ------------------------------------------------------------
function buildVerticalFilter(style, resolution) {
  const s = normalizeStyle(style);
  const size = normalizeSize(resolution);
  const { w, h } = VERTICAL_SIZES[size];

  if (s === 'crop') {
    // Perbesar sampai menutupi layar, lalu potong tengahnya
    return `scale=${w}:${h}:force_original_aspect_ratio=increase,` +
           `crop=${w}:${h},` +
           `format=yuv420p`;
  }

  if (s === 'pad') {
    // Kecilkan sampai masuk seluruhnya, sisanya dihitamkan
    return `scale=${w}:${h}:force_original_aspect_ratio=decrease,` +
           `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,` +
           `format=yuv420p`;
  }

  // BLUR (default, gaya HP): salinan buram memenuhi layar,
  // video asli di tengah. Blur dikerjakan pada ukuran kecil
  // lalu diperbesar -> hemat CPU, hasil tetap halus.
  const bw = Math.max(2, Math.round(w / 8));
  const bh = Math.max(2, Math.round(h / 8));
  return `split=2[bg][fg];` +
         `[bg]scale=${w}:${h}:force_original_aspect_ratio=increase,` +
         `crop=${w}:${h},scale=${bw}:${bh},gblur=sigma=12,scale=${w}:${h}[bgb];` +
         `[fg]scale=${w}:${h}:force_original_aspect_ratio=decrease[fgs];` +
         `[bgb][fgs]overlay=(W-w)/2:(H-h)/2,format=yuv420p[v]`;
}

// Mode blur butuh filter_complex + map; crop & pad cukup -vf
function usesComplexFilter(style) {
  return normalizeStyle(style) === 'blur';
}

// ------------------------------------------------------------
//  Pengaturan encoder untuk streaming vertikal
//  (copy codec TIDAK BISA dipakai — ukuran harus diubah,
//   jadi video wajib di-encode ulang)
// ------------------------------------------------------------
function buildEncoderArgs(opts = {}) {
  const videoBitrate = opts.videoBitrate || '2500k';
  const audioBitrate = opts.audioBitrate || '128k';
  const fps = String(opts.fps || 30);
  // YouTube: keyframe tiap 2 detik -> gop = 2 * fps
  const gop = String(parseInt(fps, 10) * 2);

  return [
    '-c:v', 'libx264',
    '-preset', opts.preset || 'veryfast',
    '-profile:v', 'high',
    '-pix_fmt', 'yuv420p',
    '-r', fps,
    '-g', gop,
    '-keyint_min', gop,
    '-sc_threshold', '0',
    '-b:v', videoBitrate,
    '-maxrate', videoBitrate,
    '-bufsize', doubleBitrate(videoBitrate),
    '-c:a', 'aac',
    '-b:a', audioBitrate,
    '-ar', '44100',
    '-ac', '2'
  ];
}

function doubleBitrate(br) {
  const m = String(br).match(/^(\d+)\s*k$/i);
  if (!m) return br;
  return (parseInt(m[1], 10) * 2) + 'k';
}

// ------------------------------------------------------------
//  Susun potongan argumen FFmpeg untuk video vertikal.
//  Dipakai oleh queue.js saat mode vertikal aktif.
//
//  BAWAAN = 'copy' (tanpa encode ulang, tanpa filter).
//  Video sudah disiapkan user (9:16 atau 16:9), jadi FFmpeg
//  TIDAK boleh mengubah resolusi/aspek maupun menambah efek.
//  Mode 'encode' hanya dipakai bila berkas tidak layak di-copy
//  (codec bukan H.264, timestamp kotor) — dan itupun resolusi
//  TIDAK diubah.
// ------------------------------------------------------------
function buildVerticalArgs(options = {}) {
  const style = normalizeStyle(options.verticalStyle);
  const size = normalizeSize(options.resolution);

  if (options.mode !== 'encode') {
    // Video SELALU di-copy (bagian berat). Audio: copy bila sudah AAC,
    // kalau bukan/tidak diketahui → sandikan ulang ke AAC (sangat murah).
    const audioAac = String(options.audioCodec || options.info && options.info.codecAudio || '').toLowerCase() === 'aac';
    const args = ['-c:v', 'copy'];
    if (audioAac) args.push('-c:a', 'copy');
    else args.push('-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
    return {
      args,
      filter: null, style: null, size: null, reencode: false,
      catatan: 'mode copy — resolusi & aspek video dibiarkan apa adanya'
    };
  }

  const filter = buildVerticalFilter(style, size);
  const enc = buildEncoderArgs(options);
  const out = [];

  if (usesComplexFilter(style)) {
    out.push('-filter_complex', filter, '-map', '[v]', '-map', '0:a?');
  } else {
    out.push('-vf', filter);
  }
  out.push(...enc);
  return { args: out, filter, style, size, reencode: true };
}

// ------------------------------------------------------------
//  Info untuk UI
// ------------------------------------------------------------
function listSizes() {
  return Object.keys(VERTICAL_SIZES).map(k => ({ value: k, label: VERTICAL_SIZES[k].label }));
}
function listStyles() {
  return Object.keys(VERTICAL_STYLES).map(k => ({
    value: k, label: VERTICAL_STYLES[k].label, isDefault: !!VERTICAL_STYLES[k].default
  }));
}
function describe(style, resolution) {
  const s = normalizeStyle(style), z = normalizeSize(resolution);
  return {
    vertical: true, size: z, style: s,
    dimension: VERTICAL_SIZES[z].label,
    styleLabel: VERTICAL_STYLES[s].label,
    aspect: '9:16',
    reencode: true,
    youtubeResolution: 'variable',   // YouTube wajib 'variable' untuk non-16:9
    youtubeFrameRate: 'variable'
  };
}

module.exports = {
  VERTICAL_SIZES, VERTICAL_STYLES, DEFAULT_SIZE, DEFAULT_STYLE,
  isVerticalSize, parseSize, normalizeStyle, normalizeSize,
  buildVerticalFilter, usesComplexFilter, buildEncoderArgs,
  buildVerticalArgs, listSizes, listStyles, describe
};
