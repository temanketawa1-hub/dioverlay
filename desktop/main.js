// Dioverlay Desktop: controller + output engine (NDI, DeckLink SDI, HDMI display)
const { app, BrowserWindow, ipcMain, screen, shell, session, desktopCapturer } = require('electron');
const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const outputs = require('./outputs');
const { createAmcp } = require('./amcp');

const PORT = Number(process.env.DIOVERLAY_PORT || 7070);
const AMCP_PORT = Number(process.env.DIOVERLAY_AMCP_PORT || 5250);
const APP_HTML = path.join(__dirname, 'app', 'index.html');
const STATIC_FILES = {
  '/login': ['login.html', 'text/html; charset=utf-8'],
  '/login.html': ['login.html', 'text/html; charset=utf-8'],
  '/login-hero.jpg': ['login-hero.jpg', 'image/jpeg']
};
let ctrl = null;

/* ---- local server: serves the app and relays live state to any browser source on the LAN ---- */
const clients = new Set();
let lastState = null;
function startServer() {
  const srv = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*' });
      res.write('retry: 1000\n\n');
      if (lastState) res.write(`data: ${lastState}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url === '/sync' && req.method === 'POST') {
      // only the controller on this PC may push state
      const ip = req.socket.remoteAddress || '';
      if (!/^(::1|127\.|::ffff:127\.)/.test(ip)) { res.writeHead(403); return res.end(); }
      let body = '';
      req.on('data', c => { body += c; if (body.length > 64e6) req.destroy(); });
      req.on('end', () => {
        try { const msg = JSON.parse(body); if (msg.S) lastState = body; } catch { res.writeHead(400); return res.end(); }
        for (const c of clients) c.write(`data: ${body}\n\n`);
        res.writeHead(204); res.end();
      });
      return;
    }
    if (url === '/api' || url.startsWith('/api/')) {
      // remote control for Stream Deck / Bitfocus Companion / scripts on the LAN, e.g. GET /api/take, /api/scene?n=2, /api/set?name=Budi
      const head = { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
      if (req.method === 'OPTIONS') { res.writeHead(204, { ...head, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' }); return res.end(); }
      const action = decodeURIComponent(url.slice(5)).toUpperCase().replace(/[^A-Z_]/g, '');
      if (!action) {
        res.writeHead(200, head);
        return res.end(JSON.stringify({ app: 'Dioverlay', actions: ['take', 'auto', 'next', 'prev', 'cue?n=1', 'scene?n=1', 'out', 'clear', 'update', 'bump?text=GOAL!', 'goal_a', 'goal_b', 'kill?team=a', 'clock', 'clock_reset', 'person_next', 'person_take', 'mode_umum', 'mode_sport', 'mode_esports', 'template?id=lt-modern', 'set?name=..&title=..&scoreA=1'] }));
      }
      const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
      const run = payload => {
        if (!ctrl || ctrl.isDestroyed()) { res.writeHead(503, head); return res.end('{"ok":false,"error":"controller belum siap"}'); }
        ctrl.webContents.send('dio:cmd', { action, payload });
        res.writeHead(200, head); res.end(JSON.stringify({ ok: true, action }));
      };
      if (req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
        req.on('end', () => { let j = {}; try { j = body ? JSON.parse(body) : {}; } catch { j = {}; } run({ ...q, ...(j && typeof j === 'object' ? j : {}) }); });
        return;
      }
      return run(q);
    }
    if (url === '/' || url === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(APP_HTML).pipe(res);
    }
    // halaman login (sebelum masuk) dan gambarnya, disalin dari login.html saat build
    if (STATIC_FILES[url]) {
      const [file, type] = STATIC_FILES[url];
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      return fs.createReadStream(path.join(__dirname, 'app', file)).pipe(res);
    }
    res.writeHead(404); res.end();
  });
  return new Promise((ok, fail) => { srv.on('error', fail); srv.listen(PORT, '0.0.0.0', () => ok(srv)); });
}

function lanUrls() {
  const r = [];
  for (const list of Object.values(os.networkInterfaces())) for (const n of list || []) if (n.family === 'IPv4' && !n.internal) r.push(`http://${n.address}:${PORT}/#output`);
  return r;
}

/* ---- IPC for the controller page ---- */
ipcMain.handle('dio:info', async () => ({
  port: PORT,
  localUrl: `http://127.0.0.1:${PORT}/#output`,
  lanUrls: lanUrls(),
  devices: await outputs.detect(screen),
  running: outputs.list()
}));
ipcMain.handle('dio:start', async (_e, cfg) => outputs.start(cfg, { base: `http://127.0.0.1:${PORT}/`, screen }));
ipcMain.handle('dio:stop', async (_e, id) => outputs.stop(id));
ipcMain.handle('dio:open', async (_e, url) => { if (/^https?:\/\//.test(url)) await shell.openExternal(url); });

/* ---- stream langsung (RTMP): WebM dari layar output dikirim renderer, dipipa ke ffmpeg bawaan, lalu ke server ---- */
let streamProc = null;
let streamErr = '';
function ffmpegBin() {
  let p = null;
  try { p = require('ffmpeg-static'); } catch (_) { return null; }
  if (!p) return null;
  return p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}
function sendStreamStatus(msg) { try { if (ctrl && !ctrl.isDestroyed()) ctrl.webContents.send('dio:stream-status', msg); } catch (_) {} }
ipcMain.handle('dio:stream-start', async (_e, cfg) => {
  if (streamProc) return { ok: false, error: 'stream sudah berjalan' };
  const url = String((cfg && cfg.url) || '');
  if (!/^rtmps?:\/\/\S+$/.test(url)) return { ok: false, error: 'alamat RTMP tidak valid' };
  const bin = ffmpegBin();
  if (!bin || !fs.existsSync(bin)) return { ok: false, error: 'ffmpeg tidak ditemukan di aplikasi ini' };
  streamErr = '';
  const args = ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-b:v', '4500k', '-maxrate', '4500k', '-bufsize', '9000k',
    '-pix_fmt', 'yuv420p', '-g', '60', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-f', 'flv', url];
  const proc = spawn(bin, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  streamProc = proc;
  proc.stdin.on('error', () => {});
  proc.stderr.on('data', d => { streamErr = (streamErr + d.toString()).slice(-600); });
  proc.on('error', e => { if (streamProc === proc) { streamProc = null; sendStreamStatus({ state: 'stopped', error: e.message }); } });
  proc.on('exit', code => { if (streamProc === proc) { streamProc = null; sendStreamStatus({ state: 'stopped', code, error: streamErr.trim() }); } });
  sendStreamStatus({ state: 'live' });
  return { ok: true };
});
ipcMain.on('dio:stream-data', (_e, buf) => {
  if (streamProc && streamProc.stdin && streamProc.stdin.writable) { try { streamProc.stdin.write(Buffer.from(buf)); } catch (_) {} }
});
ipcMain.handle('dio:stream-stop', async () => {
  const proc = streamProc;
  if (!proc) return { ok: true };
  streamProc = null;
  try { proc.stdin.end(); } catch (_) {}
  setTimeout(() => { try { if (proc.exitCode === null) proc.kill(); } catch (_) {} }, 4000);
  return { ok: true };
});
app.on('before-quit', () => { if (streamProc) { try { streamProc.kill(); } catch (_) {} } });

/* ---- AMCP (protokol CasparCG): perintah diteruskan ke controller, INFO dibaca dari state terakhir ---- */
const amcp = createAmcp({
  port: AMCP_PORT,
  getState: () => lastState,
  send: payload => {
    if (!ctrl || ctrl.isDestroyed()) return false;
    ctrl.webContents.send('dio:cmd', { action: 'amcp', payload });
    return true;
  }
});

app.whenReady().then(async () => {
  // Rekam output (tombol di drawer Output): pilih jendela "Dioverlay Output", kalau tidak ada pakai layar utama.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['window', 'screen'] });
      const pick = sources.find(s => /Dioverlay Output/i.test(s.name)) || sources.find(s => s.id.startsWith('screen:')) || sources[0];
      callback(pick ? { video: pick, audio: 'loopback' } : {});
    } catch (e) {
      console.error('Rekam: gagal memilih sumber', e.message);
      callback({});
    }
  });
  try { await startServer(); } catch (e) { console.error('Server gagal', e); }
  try { await amcp.start(); console.log('AMCP aktif di port', AMCP_PORT); } catch (e) { console.error('AMCP gagal', e.message); }
  ctrl = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1100, minHeight: 700, backgroundColor: '#0b0b0d', title: 'Dioverlay',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false }
  });
  ctrl.loadURL(`http://127.0.0.1:${PORT}/`);
  ctrl.webContents.setWindowOpenHandler(({ url }) => (url.startsWith(`http://127.0.0.1:${PORT}/`)
    ? { action: 'allow', overrideBrowserWindowOptions: { backgroundColor: '#00000000', transparent: false, autoHideMenuBar: true } }
    : (shell.openExternal(url), { action: 'deny' })));
  ctrl.on('closed', () => { outputs.stopAll(); app.quit(); });
  if (process.env.DIO_SHOT) {
    ctrl.webContents.on('did-finish-load', () => setTimeout(async () => {
      await ctrl.webContents.executeJavaScript("document.querySelector('[data-act=drawer][data-a=output]').click()");
      setTimeout(async () => { fs.writeFileSync(process.env.DIO_SHOT, (await ctrl.webContents.capturePage()).toPNG()); app.quit(); }, 1500);
    }, 1500));
  }
  if (process.env.DIO_SELFTEST) {
    ctrl.webContents.on('did-finish-load', () => setTimeout(async () => {
      console.log('DETECT', JSON.stringify(await outputs.detect(screen)));
      const r = await outputs.start({ type: 'ndi', name: 'Dioverlay Test', mode: '720p60' }, { base: `http://127.0.0.1:${PORT}/`, screen });
      console.log('START', JSON.stringify(r));
      await ctrl.webContents.executeJavaScript("document.querySelector('[data-act=take]').click()");
      setTimeout(async () => { const o = outputs.get(r.id); console.log('OUTDOM', await o.stat.win.webContents.executeJavaScript('location.href+" layers="+document.querySelectorAll("#outL .layer").length+" bodybg="+getComputedStyle(document.body).backgroundColor'), 'CTRL', await ctrl.webContents.executeJavaScript('document.querySelector("#onair").textContent')); const b = o && o.stat.last; let op = 0; if (b) for (let i = 3; i < b.length; i += 4) if (b[i] > 0) op++; console.log('FRAMES', o && o.stat.frames, 'opaquePixels', op, 'of', b ? b.length / 4 : 0); outputs.stopAll(); app.quit(); }, 4000);
    }, 1500));
  }
});
app.on('window-all-closed', () => { outputs.stopAll(); app.quit(); });
