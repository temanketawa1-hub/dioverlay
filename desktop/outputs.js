// Output engines: NDI (grandi), Blackmagic DeckLink (macadam), and fullscreen windows on any display.
const { BrowserWindow } = require('electron');

const MODES = {
  '1080p60': { w: 1920, h: 1080, fps: 60, bmd: 'bmdModeHD1080p6000' },
  '1080p50': { w: 1920, h: 1080, fps: 50, bmd: 'bmdModeHD1080p50' },
  '1080p30': { w: 1920, h: 1080, fps: 30, bmd: 'bmdModeHD1080p30' },
  '1080i50': { w: 1920, h: 1080, fps: 25, bmd: 'bmdModeHD1080i50' },
  '720p60': { w: 1280, h: 720, fps: 60, bmd: 'bmdModeHD720p60' }
};

let grandiMod = null, grandiErr = '';
async function grandi() {
  if (grandiMod || grandiErr) return grandiMod;
  try { const m = await import('grandi'); grandiMod = m.default || m; } catch (e) { grandiErr = e.message; }
  return grandiMod;
}
let macadamMod = null, macadamErr = '';
function macadam() {
  if (macadamMod || macadamErr) return macadamMod;
  try { macadamMod = require('macadam'); } catch (e) { macadamErr = e.message; }
  return macadamMod;
}

async function detect(screen) {
  const prim = screen.getPrimaryDisplay().id;
  const displays = screen.getAllDisplays().map((d, i) => ({
    id: d.id, primary: d.id === prim,
    label: `${d.label || 'Layar ' + (i + 1)} · ${d.size.width}×${d.size.height}${d.id === prim ? ' (layar utama)' : ''}`
  }));
  const g = await grandi();
  const ndi = g ? { available: !!g.isSupportedCPU(), version: g.version() } : { available: false, error: grandiErr };
  // Deteksi DeckLink dicatat langkah demi langkah supaya penyebab gagal kelihatan di aplikasi.
  const m = macadam();
  const diag = [];
  let decklink = { available: false, devices: [], error: '', diag };
  if (!m) {
    decklink.error = 'Modul DeckLink (macadam) tidak termuat';
    diag.push('macadam: ' + (macadamErr || 'tidak terpasang (npm install gagal?)'));
  } else {
    diag.push('macadam: termuat, fungsi: ' + Object.keys(m).slice(0, 15).join(', '));
    if (typeof m.getDeviceInfo !== 'function') {
      decklink.error = 'Modul macadam tidak punya getDeviceInfo (versi berbeda)';
    } else {
      try {
        const info = m.getDeviceInfo() || [];
        diag.push('getDeviceInfo: ' + info.length + ' kartu');
        decklink = {
          available: info.length > 0,
          devices: info.map((d, i) => ({ index: i, name: d.displayName || d.modelName || 'DeckLink ' + (i + 1), external: !!d.supportsExternalKeying, internal: !!d.supportsInternalKeying })),
          error: info.length ? '' : 'Tidak ada kartu Blackmagic terdeteksi',
          diag
        };
      } catch (e) { decklink.error = 'getDeviceInfo gagal: ' + e.message; diag.push(decklink.error); }
    }
  }
  diag.push('layar terdeteksi: ' + displays.length);
  return { displays, ndi, decklink };
}

/* offscreen renderer of the transparent #output page */
function makeEngine(base, mode, onFrame, stat) {
  const win = new BrowserWindow({
    show: false, width: mode.w, height: mode.h, useContentSize: true, frame: false,
    transparent: true, backgroundColor: '#00000000',
    webPreferences: { offscreen: true, backgroundThrottling: false }
  });
  let last = null;
  win.webContents.setFrameRate(Math.min(60, mode.fps));
  win.webContents.on('paint', (_e, _dirty, image) => {
    const s = image.getSize();
    last = (s.width === mode.w && s.height === mode.h ? image : image.resize({ width: mode.w, height: mode.h, quality: 'good' })).toBitmap();
  });
  win.loadURL(base + '?local#output'); if (stat) stat.win = win;
  const timer = setInterval(() => { if (last) { stat.frames++; onFrame(last); } }, 1000 / mode.fps);
  return { stop() { clearInterval(timer); if (!win.isDestroyed()) win.destroy(); } };
}

// Chromium gives premultiplied BGRA; NDI and DeckLink keyers want straight alpha.
function unpremultiply(src) {
  const b = Buffer.from(src);
  for (let i = 0; i < b.length; i += 4) {
    const a = b[i + 3];
    if (a && a < 255) { const f = 255 / a; b[i] = Math.min(255, b[i] * f + 0.5); b[i + 1] = Math.min(255, b[i + 1] * f + 0.5); b[i + 2] = Math.min(255, b[i + 2] * f + 0.5); }
  }
  return b;
}

const running = new Map();
let seq = 0;
async function start(cfg, { base, screen }) {
  const mode = MODES[cfg.mode] || MODES['1080p60'];
  const id = 'o' + (++seq);
  if (cfg.type === 'display') {
    const d = screen.getAllDisplays().find(x => String(x.id) === String(cfg.displayId)) || screen.getPrimaryDisplay();
    const bg = ['green', 'black', 'blue', 'fill', 'key'].includes(cfg.bg) ? cfg.bg : 'black';
    const win = new BrowserWindow({ x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height, frame: false, fullscreen: true, autoHideMenuBar: true, backgroundColor: bg === 'green' ? '#00b140' : bg === 'blue' ? '#0047bb' : '#000000', webPreferences: { backgroundThrottling: false } });
    win.setBounds(d.bounds); win.setFullScreen(true);
    win.loadURL(base + '?local#output-' + bg);
    const label = `Layar: ${cfg.label || d.id} · ${bg.toUpperCase()}`;
    win.on('closed', () => running.delete(id));
    running.set(id, { id, type: 'display', label, stop: () => { if (!win.isDestroyed()) win.close(); } });
    return { ok: true, id, label };
  }
  if (cfg.type === 'ndi') {
    const g = await grandi();
    if (!g) return { ok: false, error: 'Modul NDI tidak bisa dimuat: ' + grandiErr };
    const name = (cfg.name || 'Dioverlay').slice(0, 60);
    const sender = await g.send({ name, clockVideo: false });
    let busy = false; const stat = { frames: 0, last: null };
    const eng = makeEngine(base, mode, async buf => {
      if (busy) return; busy = true;
      try {
        stat.last = buf;
        await sender.video({ xres: mode.w, yres: mode.h, frameRateN: mode.fps * 1000, frameRateD: 1000, pictureAspectRatio: 16 / 9, fourCC: g.FourCC.BGRA, frameFormatType: g.FrameType ? g.FrameType.Progressive : 1, lineStrideBytes: mode.w * 4, data: unpremultiply(buf) });
      } catch (e) { /* drop frame */ } finally { busy = false; }
    }, stat);
    const label = `NDI: ${name} · ${cfg.mode || '1080p60'}`;
    running.set(id, { id, type: 'ndi', label, stat, stop: () => { eng.stop(); try { sender.destroy(); } catch {} } });
    return { ok: true, id, label };
  }
  if (cfg.type === 'decklink') {
    const m = macadam();
    if (!m) return { ok: false, error: 'Modul DeckLink belum terpasang. Instal Blackmagic Desktop Video lalu jalankan ulang.' };
    const keying = cfg.keying === 'external' || cfg.keying === 'internal';
    const opts = { deviceIndex: +cfg.device || 0, displayMode: m[mode.bmd], pixelFormat: m.bmdFormat8BitBGRA };
    if (keying) Object.assign(opts, { enableKeying: true, isExternal: cfg.keying === 'external', level: 255 });
    let pb;
    try { pb = await m.playback(opts); } catch (e) { return { ok: false, error: 'DeckLink menolak: ' + e.message }; }
    let busy = false; const stat = { frames: 0 };
    const eng = makeEngine(base, mode, async buf => {
      if (busy) return; busy = true;
      try { await pb.displayFrame(keying ? unpremultiply(buf) : buf); } catch (e) {} finally { busy = false; }
    }, stat);
    const label = `DeckLink ${(+cfg.device || 0) + 1}: ${cfg.label || ''} · ${keying ? (cfg.keying === 'external' ? 'Key & Fill (2 SDI)' : 'Internal key') : 'Fill'} · ${cfg.mode || '1080p60'}`;
    running.set(id, { id, type: 'decklink', label, stop: () => { eng.stop(); try { pb.stop(); } catch {} } });
    return { ok: true, id, label };
  }
  return { ok: false, error: 'Jenis output tidak dikenal' };
}
function stop(id) { const o = running.get(id); if (o) { o.stop(); running.delete(id); } return list(); }
function stopAll() { for (const id of [...running.keys()]) stop(id); }
function list() { return [...running.values()].map(({ id, type, label }) => ({ id, type, label })); }

function get(id) { return running.get(id); }
module.exports = { detect, start, stop, stopAll, list, get, MODES };
