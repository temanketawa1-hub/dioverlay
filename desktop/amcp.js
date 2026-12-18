// AMCP server (protokol kontrol CasparCG) untuk Dioverlay.
// Software automation yang sudah pakai CasparCG bisa langsung mengirim perintah ke sini.
// Layer CasparCG n dipetakan ke slot Dioverlay SLOTS[n-1]; lihat INFO untuk daftarnya.
const net = require('net');

const VERSION = '2.4.0 Dioverlay';
const SLOTS = ['cam','ar','video','ear','emini','ehud','ecam','etop','score','stat','panel','an','card','var','ref','ewp','lt','ticker','cd','tod','img','epanel','full','bug'];
// Fungsi yang bisa dipanggil lewat INVOKE. Nama harus sama dengan aksi di controller (TRIG).
// Jumlah channel yang tersedia. Channel 1 = program utama; channel 2..MAX_CHAN = program terpisah (output #output-chN).
const MAX_CHAN = 4;
const INVOKE_FUNCS = ['TAKE','AUTO','CLEAR','OUT','NEXT','PREV','UPDATE','GOAL_A','GOAL_B','KILL','BUMP','CLOCK','CLOCK_RESET','PERSON_NEXT','PERSON_TAKE','MODE_UMUM','MODE_SPORT','MODE_ESPORTS'];

// Pecah baris AMCP menjadi token. Token dalam tanda kutip boleh berisi spasi, dan \" dipakai untuk kutip di dalamnya.
function tokenize(line) {
  const out = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && line[i] === ' ') i++;
    if (i >= line.length) break;
    if (line[i] === '"') {
      let s = '';
      i++;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && line[i + 1] === '"') { s += '"'; i += 2; continue; }
        s += line[i++];
      }
      i++;
      out.push(s);
    } else {
      let s = '';
      while (i < line.length && line[i] !== ' ') s += line[i++];
      out.push(s);
    }
  }
  return out;
}

// Data template: JSON {"name":"Budi"} atau XML CasparCG <data id="name" value="Budi"/>.
// Blend mode mixer yang diizinkan (sesuai CasparCG BLEND).
const BLENDS = ['normal', 'multiply', 'screen', 'overlay', 'add', 'lighten', 'darken'];

function parseData(raw) {
  if (!raw) return {};
  const t = raw.trim();
  if (t.startsWith('{')) { try { const o = JSON.parse(t); return o && typeof o === 'object' ? o : {}; } catch { return {}; } }
  const out = {};
  const re = /<data\s+id="([^"]+)"\s+value="([^"]*)"\s*\/?>/g;
  let m;
  while ((m = re.exec(t))) out[m[1]] = m[2].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return out;
}

// "1-17" → { channel:1, layer:17 }. Tanpa channel dianggap channel 1.
function parseLayer(s) {
  const m = /^(\d+)(?:-(\d+))?$/.exec(String(s || ''));
  if (!m) return null;
  if (m[2] === undefined) return { channel: 1, layer: +m[1] };
  return { channel: +m[1], layer: +m[2] };
}

function createAmcp({ port = 5250, host = '0.0.0.0', send, getState }) {
  const pending = {}; // layer → { tpl, data } hasil CG ADD, belum tayang sampai PLAY
  const clients = new Set();

  // State terakhir dari controller: { S: {...program...}, tpls: [...daftar template...] }
  const state = () => {
    try { const s = getState && getState(); return s ? JSON.parse(s) : null; } catch { return null; }
  };
  const onAir = (ch = 1) => {
    const s = state();
    if (!s || !s.S) return {};
    return (ch > 1 ? (s.S.chans && s.S.chans[ch]) : s.S.program) || {};
  };
  // Klip dikenali kalau namanya ada di pustaka controller (daftar dikirim lewat sync sebagai `clips`).
  const clipKnown = name => {
    const s = state();
    const b = v => String(v || '').split(/[\\/]/).pop().toLowerCase();
    return !!(s && Array.isArray(s.clips) && s.clips.some(c => b(c) === b(name)));
  };
  // Kalau controller belum pernah sync, template tidak bisa dicek; diteruskan saja.
  const tplKnown = name => {
    const s = state();
    if (!s || !Array.isArray(s.tpls)) return true;
    return s.tpls.some(x => x.toLowerCase() === String(name || '').toLowerCase());
  };

  // Layer yang dikenal: 1..SLOTS.length. Kirim perintah ke controller, balas sesuai hasilnya.
  function dispatch(payload) {
    if (!send) return false;
    return send(payload) !== false;
  }

  function run(line) {
    const tk = tokenize(line.trim());
    if (!tk.length) return null;
    const cmd = tk[0].toUpperCase();

    if (cmd === 'VERSION') return `201 VERSION OK\r\n${VERSION}\r\n`;
    if (cmd === 'PING') return '202 PING OK\r\n';
    if (cmd === 'BYE') return '201 BYE OK\r\n';

    if (cmd === 'INFO') {
      const ch = tk[1] ? parseLayer(tk[1]) : null;
      if (tk[1] && (!ch || ch.channel !== 1)) return '404 INFO ERROR\r\n';
      const prog = onAir();
      const rows = SLOTS.map((slot, i) => {
        const L = prog[slot];
        const t = L ? L.tpl : '';
        return `1-${i + 1}\t${slot}\t${t}`;
      });
      return `201 INFO OK\r\n${rows.join('\r\n')}\r\n`;
    }

    if (cmd === 'CLEAR') {
      // CLEAR 2 = kosongkan channel 2 (sama seperti CasparCG); CLEAR tanpa argumen = channel 1
      const chan = tk[1] ? +(/^(\d+)(?:-\d+)?$/.exec(tk[1]) || [])[1] : 1;
      if (!chan || chan < 1 || chan > MAX_CHAN) return '404 CLEAR ERROR\r\n';
      dispatch({ op: 'clearall', chan });
      return '202 CLEAR OK\r\n';
    }

    if (cmd === 'STOP') {
      const at = parseLayer(tk[1]);
      if (!at || at.channel < 1 || at.channel > MAX_CHAN || at.layer < 1 || at.layer > SLOTS.length) return '404 STOP ERROR\r\n';
      dispatch({ op: 'stop', layer: at.layer, chan: at.channel });
      return '202 STOP OK\r\n';
    }

    if (cmd === 'LOADBG') {
      // LOADBG 1-3 "klip.mp4": siapkan klip di layer video tanpa menayangkannya (cue)
      const at = parseLayer(tk[1]);
      const name = tk[2];
      if (!at || at.channel !== 1 || SLOTS[at.layer - 1] !== 'video') return '404 LOADBG ERROR\r\n';
      if (!name) return '400 LOADBG ERROR\r\n';
      if (!clipKnown(name)) return '404 LOADBG ERROR\r\n';
      dispatch({ op: 'cue', layer: at.layer, name });
      return '202 LOADBG OK\r\n';
    }

    if (cmd === 'PLAY') {
      // PLAY 1-3 "klip.mp4" → tayang langsung · PLAY 1-3 → tayang klip yang sudah di-LOADBG (cue)
      const at = parseLayer(tk[1]);
      const name = tk[2] || '';
      if (!at || at.channel !== 1 || SLOTS[at.layer - 1] !== 'video') return '404 PLAY ERROR\r\n';
      if (name) {
        if (!clipKnown(name)) return '404 PLAY ERROR\r\n';
      } else {
        const s = state();
        const cue = s && s.S && s.S.m && s.S.m.vidCue;
        if (!cue || !clipKnown(cue.name)) return '404 PLAY ERROR\r\n';
      }
      dispatch({ op: 'clip', layer: at.layer, name });
      return '202 PLAY OK\r\n';
    }

    if (cmd === 'PAUSE' || cmd === 'RESUME') {
      // PAUSE 1-3 · RESUME 1-3: jeda / lanjut klip yang sedang tayang di layer video
      const at = parseLayer(tk[1]);
      if (!at || at.channel !== 1 || SLOTS[at.layer - 1] !== 'video') return `404 ${cmd} ERROR\r\n`;
      dispatch({ op: 'vidctl', layer: at.layer, action: cmd === 'PAUSE' ? 'pause' : 'resume' });
      return `202 ${cmd} OK\r\n`;
    }

    if (cmd === 'SEEK') {
      // SEEK 1-3 12.5 : lompat ke detik ke-12,5 pada klip yang sedang tayang
      const at = parseLayer(tk[1]);
      const sec = tk[2] === undefined || tk[2] === '' ? NaN : Number(tk[2]);
      if (!at || at.channel !== 1 || SLOTS[at.layer - 1] !== 'video' || !Number.isFinite(sec) || sec < 0) return '404 SEEK ERROR\r\n';
      dispatch({ op: 'vidctl', layer: at.layer, action: 'seek', sec });
      return '202 SEEK OK\r\n';
    }

    if (cmd === 'INVOKE') {
      // INVOKE 1-1 TAKE · INVOKE 1-1 BUMP "GOAL!" · INVOKE 1-1 GOAL_B
      const at = parseLayer(tk[1]);
      const fn = String(tk[2] || '').toUpperCase();
      if (!at || at.channel !== 1 || at.layer < 1 || at.layer > SLOTS.length) return '404 INVOKE ERROR\r\n';
      if (!INVOKE_FUNCS.includes(fn)) return '404 INVOKE ERROR\r\n';
      dispatch({ op: 'invoke', fn, text: tk[3] || '', team: tk[3] || '' });
      return '202 INVOKE OK\r\n';
    }

    if (cmd === 'MIXER') {
      // MIXER 1-17 OPACITY 0.5 · MIXER 1-17 FILL x y sx sy (0..1, 1 = 1920×1080) · MIXER 1-17 CLEAR
      const at = parseLayer(tk[1]);
      if (!at || at.channel !== 1 || at.layer < 1 || at.layer > SLOTS.length) return '404 MIXER ERROR\r\n';
      const layer = at.layer;
      const sub = (tk[2] || '').toUpperCase();
      if (sub === 'OPACITY') {
        const v = Number(tk[3]);
        if (!(v >= 0 && v <= 1)) return '400 MIXER ERROR\r\n';
        dispatch({ op: 'mixer', layer, opacity: Math.round(v * 100) });
        return '202 MIXER OPACITY OK\r\n';
      }
      if (sub === 'FILL') {
        const [x, y, sx] = tk.slice(3, 6).map(Number);
        if (![x, y, sx].every(Number.isFinite)) return '400 MIXER ERROR\r\n';
        dispatch({ op: 'mixer', layer, fill: { x: Math.round(x * 1920), y: Math.round(y * 1080), scale: Math.round(sx * 100) } });
        return '202 MIXER FILL OK\r\n';
      }
      if (sub === 'CLEAR') {
        dispatch({ op: 'mixer', layer, clear: true });
        return '202 MIXER CLEAR OK\r\n';
      }
      // MIXER 3 VOLUME 0.5 → volume klip pada layer video (0..1)
      if (sub === 'VOLUME') {
        const v = Number(tk[3]);
        if (tk[3] === undefined || !(v >= 0 && v <= 1)) return '400 MIXER ERROR\r\n';
        if (SLOTS[layer - 1] !== 'video') return '404 MIXER ERROR\r\n';
        dispatch({ op: 'vidctl', action: 'volume', value: v });
        return '202 MIXER VOLUME OK\r\n';
      }
      // MIXER 1-17 BLEND MULTIPLY · MIXER 1-17 BRIGHTNESS 1.2 (0..3; juga CONTRAST, SATURATION)
      if (sub === 'BLEND') {
        const b = (tk[3] || '').toLowerCase();
        if (!BLENDS.includes(b)) return '400 MIXER ERROR\r\n';
        dispatch({ op: 'mixer', layer, blend: b });
        return '202 MIXER BLEND OK\r\n';
      }
      if (['BRIGHTNESS', 'CONTRAST', 'SATURATION'].includes(sub)) {
        const v = Number(tk[3]);
        if (tk[3] === undefined || !(v >= 0 && v <= 3)) return '400 MIXER ERROR\r\n';
        dispatch({ op: 'mixer', layer, color: { [sub.toLowerCase()]: v } });
        return `202 MIXER ${sub} OK\r\n`;
      }
      return '400 MIXER ERROR\r\n';
    }

    if (cmd === 'CG') {
      const at = parseLayer(tk[1]);
      const sub = (tk[2] || '').toUpperCase();
      if (!at || at.channel < 1 || at.channel > MAX_CHAN) return '404 CG ERROR\r\n';
      const layer = at.layer;
      const ch = at.channel;
      const key = ch + ':' + layer; // pending dipisah per channel
      const dsp = payload => dispatch({ chan: ch, ...payload });
      if (layer < 1 || layer > SLOTS.length) return '404 CG ERROR\r\n';

      // Data ada di token pertama yang diawali { atau < setelah posisi tertentu.
      const dataFrom = from => parseData(tk.slice(from).find(x => /^[{<]/.test(x)));

      if (sub === 'ADD') {
        // CG 1-17 ADD 1 "lt-modern" 1 "<templateData>…</templateData>"
        const tpl = tk[4];
        if (!tpl) return '400 CG ERROR\r\n';
        if (!tplKnown(tpl)) return '404 CG ERROR\r\n';
        pending[key] = { tpl, data: dataFrom(5) };
        return '202 CG ADD OK\r\n';
      }
      if (sub === 'PLAY') {
        // CG 1-17 PLAY 1 → tayangkan yang sudah di-ADD. CG 1-17 PLAY 1 "lt-modern" "<data>" → langsung.
        const named = tk[4] && !/^\d+$/.test(tk[4]) ? tk[4] : null;
        const p = named ? { tpl: named, data: dataFrom(5) } : pending[key];
        if (!p || !p.tpl) return '404 CG ERROR\r\n';
        if (!tplKnown(p.tpl)) return '404 CG ERROR\r\n';
        dsp({ op: 'play', layer, tpl: p.tpl, data: p.data || {} });
        return '202 CG PLAY OK\r\n';
      }
      if (sub === 'STOP') {
        dsp({ op: 'stop', layer });
        return '202 CG STOP OK\r\n';
      }
      if (sub === 'NEXT') {
        dsp({ op: 'next', layer });
        return '202 CG NEXT OK\r\n';
      }
      if (sub === 'UPDATE') {
        dsp({ op: 'update', layer, data: dataFrom(3) });
        return '202 CG UPDATE OK\r\n';
      }
      if (sub === 'CLEAR') {
        delete pending[key];
        dsp({ op: 'stop', layer });
        return '202 CG CLEAR OK\r\n';
      }
      if (sub === 'INFO') {
        const L = onAir(ch)[SLOTS[layer - 1]];
        if (!L) return '404 CG INFO ERROR\r\n';
        return `201 CG INFO OK\r\n${L.tpl}\r\n`;
      }
      return '400 CG ERROR\r\n';
    }

    return '400 ERROR\r\n';
  }

  const srv = net.createServer(sock => {
    clients.add(sock);
    sock.setEncoding('utf8');
    let buf = '';
    sock.on('data', chunk => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        const reply = run(line);
        if (reply) sock.write(reply);
        if (/^\s*BYE\b/i.test(line)) { sock.end(); return; }
      }
    });
    sock.on('close', () => clients.delete(sock));
    sock.on('error', () => clients.delete(sock));
  });

  return {
    run,
    start: () => new Promise((ok, fail) => { srv.on('error', fail); srv.listen(port, host, () => ok(srv)); }),
    stop: () => { for (const c of clients) c.destroy(); try { srv.close(); } catch {} },
    get port() { return port; }
  };
}

module.exports = { createAmcp, tokenize, parseData, parseLayer, SLOTS, VERSION };
