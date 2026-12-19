// Hitung panggilan & biaya kuota YouTube untuk SATU siklus live. Pakai: node hitung-api.js <src/inti> <folder-keluaran> <video.mp4>  (env: AUTOSTART=0, THUMB=gagal2|permanen, LAMA_LIVE, TUNGGU_AKHIR)
const Module = require('module'); const path = require('path'); const fs = require('fs');
const SRC = path.resolve(process.argv[2]); const WORK = path.resolve(process.argv[3]); fs.mkdirSync(WORK, { recursive: true });
const VID = process.argv[4];
const { DatabaseSync } = require('node:sqlite');
const raw = new DatabaseSync(':memory:');
raw.exec(`CREATE TABLE channels (id TEXT, name TEXT); CREATE TABLE live_channel_settings (channel_id TEXT PRIMARY KEY, settings_json TEXT, updated_at TEXT); INSERT INTO channels VALUES ('C1','Uji');`);
const fakeDB = { exec(sql, p = []) { const r = raw.prepare(sql).all(...p); if (!r.length) return []; return [{ columns: Object.keys(r[0]), values: r.map(x => Object.values(x)) }]; }, run(sql, p = []) { raw.prepare(sql).run(...p); } };

const BIAYA = { 'liveBroadcasts.insert': 50, 'liveBroadcasts.bind': 50, 'liveBroadcasts.transition': 50, 'liveStreams.insert': 50, 'videos.update': 50, 'thumbnails.set': 50, 'captions.insert': 400 };
const hitung = {}; let unit = 0, total = 0;
const catatBiaya = (jenis, ok = true) => { const c = ok ? (BIAYA[jenis] ?? 1) : 1; hitung[jenis] = (hitung[jenis] || 0) + 1; unit += c; total++; };
const jenisDari = (url, m) => { m = (m || 'GET').toUpperCase(); const u = new URL(url); const p = u.pathname.replace(/^\/(upload\/)?youtube\/v3\//, ''); const [a, b] = p.split('/'); if (m === 'GET') return a + '.list'; if (b) return a + '.' + b; if (m === 'POST') return a + '.insert'; if (m === 'PUT') return a + '.update'; return a + '.' + m; };

// ---- YouTube palsu (stateful) ----
const yt = { life: 'none', t0: 0, tags: [] };
function jawab(url, m, body) {
  const u = new URL(url); const j = jenisDari(url, m);
  if (j === 'liveBroadcasts.insert') { yt.life = 'created'; yt.t0 = Date.now(); return { id: 'B1', status: { lifeCycleStatus: 'created' } }; }
  if (j === 'liveStreams.insert') return { id: 'S1', cdn: { resolution: 'variable', frameRate: 'variable', ingestionInfo: { ingestionAddress: WORK, streamName: 'k' + Date.now() + '.flv' } } };
  if (j === 'liveBroadcasts.bind') { yt.life = 'ready'; return { id: 'B1' }; }
  if (j === 'videos.update') { try { const b = JSON.parse(body); yt.tags = (b.snippet && b.snippet.tags) || yt.tags; } catch (_) {} return {}; }
  if (j === 'videos.list') return { items: [{ snippet: { tags: yt.life === 'complete' ? yt.tags : [], categoryId: '10' }, localizations: {} }] };
  if (j === 'liveBroadcasts.list') {
    // enableAutoStart: YouTube menjadikan live sendiri 4 dtk setelah stream masuk (status 'ready' + sudah > 4 dtk)
    if (process.env.AUTOSTART !== '0' && yt.life === 'ready' && Date.now() - yt.t0 > 6000) yt.life = 'live';
    return { items: [{ id: 'B1', status: { lifeCycleStatus: yt.life }, snippet: { scheduledStartTime: new Date().toISOString() } }] };
  }
  if (j === 'liveStreams.list') return { items: [{ status: { streamStatus: 'active' } }] };
  if (j === 'liveBroadcasts.transition') {
    const to = u.searchParams.get('broadcastStatus');
    if (to === 'live' && yt.life === 'live') { const e = new Error('redundantTransition'); e.kode = 400; e.body = { error: { errors: [{ reason: 'redundantTransition' }] } }; throw e; }
    if (to === 'complete' && yt.life === 'complete') { const e = new Error('redundantTransition'); e.kode = 400; e.body = { error: { errors: [{ reason: 'redundantTransition' }] } }; throw e; }
    yt.life = to; return { status: { lifeCycleStatus: to } };
  }
  return {};
}
const kredStub = {
  async fetchYt(ch, url, o = {}) { const j = jenisDari(url, o.method); try { const r = jawab(url, o.method, o.body); catatBiaya(j); return r; } catch (e) { catatBiaya(j, false); throw e; } },
  catat() {}, kredensialUntukChannel: () => ({ id: 'cr-1' }), denganRolling: async (c, f) => f({ accessToken: 't', kred: { id: 'cr-1' } }),
};
global.fetch = async (url, o = {}) => { const j = jenisDari(url, o.method); let r; try { r = jawab(url, o.method, o.body); } catch (e) { catatBiaya(j, false); return { ok: false, status: 400, json: async () => ({ error: { message: e.message } }), text: async () => '' }; } catatBiaya(j); return { ok: true, status: 200, json: async () => r, text: async () => JSON.stringify(r) }; };
let nT = 0;
const thumbStub = { async pasangThumbnail() { catatBiaya('thumbnails.set'); nT++; if (process.env.THUMB === 'gagal2' && nT <= 2) return { ok: false, terpasang: false, alasan: 'YouTube API 404: videoNotFound' }; if (process.env.THUMB === 'permanen') return { ok: false, terpasang: false, alasan: 'Kanal belum terverifikasi — verifikasi kanal dulu' }; return { ok: true, terpasang: true, nama: 't.jpg', asal: 'uji', jalurTerpilih: '/x/t.jpg' }; } };
const stubs = { './db': { getDB: () => fakeDB, saveDB() {} }, './gdrive': {}, './token': { tokenAkses: async () => ({ accessToken: 't' }) }, './kredensial': kredStub, './thumb': thumbStub,
  './panel': { bacaKonfig: () => ({ folderUnggahan: path.dirname(VID) }), AKAR: path.dirname(VID) }, './aset': { folderKanalId: () => path.dirname(VID) } };
const orig = Module._load;
Module._load = function (req, parent, ...r) { if (parent && parent.filename && parent.filename.startsWith(SRC) && stubs[req]) return stubs[req]; return orig.call(this, req, parent, ...r); };
const live = require(path.join(SRC, 'live.js'));
const T = (() => { const t0 = Date.now(); return () => ((Date.now() - t0) / 1000).toFixed(1) + 's'; })();
const tunggu = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const r = await live.mulaiLive({ channelId: 'C1', judul: 'Uji', deskripsi: 'deskripsi', tags: ['musik', 'santai'], berkas: VID, loop: true, mode: 'encode', thumbnail: { mode: 'single', berkas: '/x/t.jpg' }, autoMulai: true, autoStop: true, durasiMenit: 0 });
  console.log(T(), 'mulaiLive ->', r.status, r.id);
  await tunggu(Number(process.env.LAMA_LIVE || 20000));
  console.log(T(), 'status =', live.siaran.get(r.id).status);
  live.hentikanLive(r.id);
  await tunggu(Number(process.env.TUNGGU_AKHIR || 75000));
  const rows = Object.entries(hitung).sort((a, b) => b[1] - a[1]);
  console.log('\n=== HASIL (' + path.basename(path.dirname(SRC)) + ') ===');
  for (const [k, n] of rows) console.log(String(n).padStart(3), 'x', k.padEnd(28), (BIAYA[k] ?? 1) * n, 'unit');
  console.log('TOTAL panggilan:', total, '| TOTAL unit kuota (perkiraan):', unit);
  const s = live.siaran.get(r.id); console.log('status akhir:', s.status, '| tag terpasang VOD:', JSON.stringify(yt.tags));
  process.exit(0);
})().catch(e => { console.error('GALAT', e); process.exit(1); });
