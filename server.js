// cloudbrowser — server browser awan gaya Puffin versi DIY.
// Chrome Headless Shell jalan di server; gambarnya (screencast CDP, JPEG)
// di-stream ke klien lewat WebSocket; sentuhan/ketikan klien diteruskan
// balik sebagai event Input CDP. Multi-sesi: tiap HP (param s) dapat
// halaman Chrome sendiri, maks MAX_SESI sesi (RAM server kecil).
//
// Env: PORT, CB_TOKEN (wajib di produksi), CHROME_BIN (path biner chrome)
const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PORT = parseInt(process.env.PORT || '8080', 10);
const TOKEN = process.env.CB_TOKEN || 'dev-token';
const CDP_PORT = 9222;
const VIEW_W = 412, VIEW_H = 915, DSF = 2;


function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const base = path.join(__dirname, 'browsers');
  try {
    for (const v of fs.readdirSync(path.join(base, 'chrome-headless-shell'))) {
      const p = path.join(base, 'chrome-headless-shell', v, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
      if (fs.existsSync(p)) return p;
    }
  } catch (e) { }
  return 'google-chrome-stable';
}

let chromeProc = null;
let cdp = null;          // koneksi CDP ke browser
let starting = null;     // promise anti dobel-start
const MAX_SESI = 4;
const sessions = new Map();  // sid -> { sid, targetId, pageSession, client, curW, curH, fresh }
function getSession(sid) {
  let s = sessions.get(sid);
  if (!s) {
    s = { sid, targetId: null, pageSession: null, client: null, curW: VIEW_W, curH: VIEW_H, fresh: true };
    sessions.set(sid, s);
  }
  return s;
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = [];
    ws.on('message', (d) => {
      let m; try { m = JSON.parse(d.toString()); } catch (e) { return; }
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) rej(new Error(JSON.stringify(m.error))); else res(m.result || {});
      } else if (m.method) {
        for (const h of this.handlers) h(m);
      }
    });
  }
  send(method, params = {}, sessionId) {
    return new Promise((res, rej) => {
      const id = ++this.id;
      this.pending.set(id, { res, rej });
      const msg = { id, method, params };
      if (sessionId) msg.sessionId = sessionId;
      this.ws.send(JSON.stringify(msg));
    });
  }
  on(fn) { this.handlers.push(fn); }
}

function httpJson(port, p) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port, path: p }, (r) => {
      let b = '';
      r.on('data', (c) => b += c);
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}

async function ensureChrome() {
  if (cdp && chromeProc && !chromeProc.killed) return;
  if (starting) return starting;
  starting = (async () => {
    const bin = findChrome();
    console.log('[cb] launching chrome:', bin);
    const extraArgs = [];
    if (process.env.CHROME_PROXY) extraArgs.push('--proxy-server=' + process.env.CHROME_PROXY);
    chromeProc = spawn(bin, [
      ...extraArgs,
      '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
      '--hide-scrollbars', '--mute-audio',
      '--remote-debugging-port=' + CDP_PORT, '--remote-debugging-address=127.0.0.1',
      '--user-data-dir=' + path.join(__dirname, '.chrome-profile'),
      '--window-size=' + VIEW_W + ',' + VIEW_H,
      'about:blank'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    chromeProc.stderr.on('data', (d) => process.stderr.write('[chrome] ' + d));
    chromeProc.on('exit', (c) => { console.log('[cb] chrome exit', c); cdp = null; chromeProc = null; for (const s of sessions.values()) { s.pageSession = null; s.targetId = null; s.client = null; s.fresh = true; } });
    let ver = null;
    for (let i = 0; i < 40 && !ver; i++) {
      try { ver = await httpJson(CDP_PORT, '/json/version'); } catch (e) { await new Promise(r => setTimeout(r, 500)); }
    }
    if (!ver) throw new Error('chrome devtools tidak kunjung siap');
    const ws = new WebSocket(ver.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    cdp = new CDP(ws);
    cdp.on((m) => {
      if (m.method === 'Page.screencastFrame') {
        for (const s of sessions.values()) {
          if (s.pageSession && s.pageSession === m.sessionId) {
            if (s.client && s.client.readyState === WebSocket.OPEN) {
              s.client.send(Buffer.from(m.params.data, 'base64'), { binary: true });
            }
            cdp.send('Page.screencastFrameAck', { sessionId: m.params.sessionId }, s.pageSession).catch(() => { });
            break;
          }
        }
      }
    });
    console.log('[cb] chrome siap');
  })();
  try { await starting; } finally { starting = null; }
}

async function startCast(s) {
  await cdp.send('Page.startScreencast',
    { format: 'jpeg', quality: 88, maxWidth: s.curW * DSF, maxHeight: s.curH * DSF, everyNthFrame: 1 }, s.pageSession);
}

async function openPageSession(s) {
  await ensureChrome();
  if (s.pageSession) {
    try { await cdp.send('Target.closeTarget', { targetId: s.targetId }); } catch (e) { }
    s.pageSession = null;
  }
  const t = await cdp.send('Target.createTarget', { url: 'about:blank' });
  s.targetId = t.targetId;
  const a = await cdp.send('Target.attachToTarget', { targetId: s.targetId, flatten: true });
  s.pageSession = a.sessionId;
  await cdp.send('Page.enable', {}, s.pageSession);
  try { await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }, s.pageSession); } catch (e) { }
  await cdp.send('Emulation.setDeviceMetricsOverride',
    { width: s.curW, height: s.curH, deviceScaleFactor: DSF, mobile: true }, s.pageSession);
  await startCast(s);
  s.fresh = true;
}

const PAGE_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<title>cloudbrowser</title>
<style>
  html,body{margin:0;padding:0;background:#000;height:100%;overflow:hidden}
  canvas{display:block;margin:0 auto;touch-action:none;background:#111}
</style></head><body>
<canvas id="cv"></canvas>
<script>
"use strict";
var cv = document.getElementById('cv'), ctx = cv.getContext('2d');
var ws = null, SW = 412, SH = 915, _retry = 0, _wantConn = true;
var img = new Image(), imgReady = false;
function stat(s) { try { CloudCtl.onStatus(s); } catch (e) {} }
function fit() {
  var W = window.innerWidth, H = window.innerHeight;
  var sc = Math.min(W / SW, H / SH);
  cv.width = Math.max(2, Math.round(SW * sc));
  cv.height = Math.max(2, Math.round(SH * sc));
  cv.style.marginTop = Math.round((H - cv.height) / 2) + 'px';
  draw();
}
function draw() { if (imgReady) { try { ctx.drawImage(img, 0, 0, cv.width, cv.height); } catch (e) {} } }
var rzT = null;
window.addEventListener('resize', function () { fit(); clearTimeout(rzT); rzT = setTimeout(sendResize, 300); });
function send(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
var _lastW = 0;
function sendResize() {
  var w = window.innerWidth;
  if (w === _lastW) return;
  _lastW = w;
  send({ t: 'resize', w: w, h: window.innerHeight });
}
window.CB = {
  connect: function () {
    var tok = '';
    try { tok = new URLSearchParams(location.search).get('token') || ''; } catch (e) {}
    var sidq = '';
    try { sidq = new URLSearchParams(location.search).get('s') || ''; } catch (e) {}
    _wantConn = true;
    try { if (ws) { ws.onclose = null; ws.close(); } } catch (e) {}
    stat('menyambung ke server cloud...');
    ws = new WebSocket('wss://' + location.host + '/stream?token=' + encodeURIComponent(tok) + (sidq ? '&s=' + encodeURIComponent(sidq) : ''));
    ws.binaryType = 'arraybuffer';
    ws.onopen = function () { _retry = 0; stat('tersambung, nunggu frame...'); sendResize(); };
    ws.onmessage = function (ev) {
      if (typeof ev.data === 'string') {
        try {
          var m = JSON.parse(ev.data);
          if (m.t === 'ready') { SW = m.w; SH = m.h; fit(); if (m.w !== window.innerWidth) { _lastW = 0; sendResize(); } stat('LIVE - browser cloud jalan'); if (m.fresh) { setTimeout(function () { CB.nav('https://www.google.com'); }, 300); } }
          if (m.t === 'err') stat('server: ' + m.msg);
          if (m.t === 'url' && m.url) { try { CloudCtl.onUrl(m.url); } catch (e) {} }
        } catch (e) {}
        return;
      }
      var ou = URL.createObjectURL(new Blob([ev.data], { type: 'image/jpeg' }));
      var im = new Image();
      im.onload = function () { img = im; imgReady = true; draw(); URL.revokeObjectURL(ou); };
      im.src = ou;
    };
    ws.onclose = function () {
      if (!_wantConn) { stat('koneksi putus'); return; }
      _retry++;
      var d = Math.min(1500 * _retry, 6000);
      stat('koneksi putus, menyambung ulang ' + Math.round(d / 1000) + ' detik...');
      setTimeout(function () { if (_wantConn) CB.connect(); }, d);
    };
    ws.onerror = function () { stat('error koneksi'); };
  },
  disconnect: function () { _wantConn = false; try { if (ws) { ws.onclose = null; ws.close(); } } catch (e) {} ws = null; },
  nav: function (u) { send({ t: 'nav', url: u }); },
  back: function () { send({ t: 'back' }); },
  reload: function () { send({ t: 'reload' }); },
  typeText: function (s) { send({ t: 'text', text: s }); },
  key: function (k) { send({ t: 'key', key: k }); }
};
var tx = 0, ty = 0, lt = 0, moved = false, lastWheel = 0;
function pos(t) {
  var r = cv.getBoundingClientRect();
  return { x: Math.round((t.clientX - r.left) * SW / r.width), y: Math.round((t.clientY - r.top) * SH / r.height) };
}
cv.addEventListener('touchstart', function (e) { var t = e.touches[0]; tx = t.clientX; ty = t.clientY; lt = Date.now(); moved = false; }, { passive: true });
cv.addEventListener('touchmove', function (e) {
  e.preventDefault();
  var t = e.touches[0];
  var r = cv.getBoundingClientRect();
  var dy = (ty - t.clientY) * SH / r.height;
  if (Math.abs(t.clientX - tx) > 6 || Math.abs(t.clientY - ty) > 6) moved = true;
  var now = Date.now();
  if (moved && now - lastWheel > 60 && Math.abs(dy) >= 3) {
    var p = pos(t);
    send({ t: 'wheel', x: p.x, y: p.y, dy: Math.round(dy) });
    lastWheel = now; tx = t.clientX; ty = t.clientY;
  }
}, { passive: false });
cv.addEventListener('touchend', function (e) {
  if (!moved && Date.now() - lt < 400) { var p = pos(e.changedTouches[0]); send({ t: 'tap', x: p.x, y: p.y }); }
});
fit();
window.__cloudReconnect = function () { _wantConn = true; _retry = 0; CB.connect(); };
setInterval(function () { send({ t: 'ping' }); }, 25000);
CB.connect();
</script></body></html>`;

const server = http.createServer((req, res) => {
  let u;
  try { u = new URL(req.url, 'http://x'); } catch (e) { res.writeHead(400); res.end('bad url'); return; }
  if (u.pathname === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return; }
  if (u.pathname === '/') {
    if (u.searchParams.get('token') !== TOKEN) { res.writeHead(403, { 'Content-Type': 'text/plain' }); res.end('token salah'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE_HTML);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('nggak ada');
});

const FOCUS_JS = `(function(x,y){try{
  if (document.activeElement && document.activeElement !== document.body) return 'sudah-fokus';
  var e = document.elementFromPoint(x, y); if (!e) return 'kosong';
  function ed(el){ return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable); }
  if (ed(e)) { e.focus(); return 'fokus-langsung'; }
  if (e.querySelector) { var q = e.querySelector('input, textarea, select, [contenteditable]'); if (q) { q.focus(); return 'fokus-anak'; } }
  if (e.closest) { var l = e.closest('label'); if (l && l.control) { l.control.focus(); return 'fokus-label'; } }
  var docs = [document];
  var ifs = document.querySelectorAll('iframe');
  for (var j = 0; j < ifs.length; j++) { try { if (ifs[j].contentDocument) docs.push(ifs[j].contentDocument); } catch (e) { } }
  var all = [];
  for (var j2 = 0; j2 < docs.length; j2++) { var nl = docs[j2].querySelectorAll('input, textarea, select, [contenteditable]'); for (var k = 0; k < nl.length; k++) all.push(nl[k]); }
  var best = null, bestD = 1e9;
  for (var i = 0; i < all.length; i++) {
    var r = all[i].getBoundingClientRect();
    if (all[i].ownerDocument !== document) {
      for (var j3 = 0; j3 < ifs.length; j3++) {
        if (ifs[j3].contentDocument === all[i].ownerDocument) {
          var fr2 = ifs[j3].getBoundingClientRect();
          r = { left: r.left + fr2.left, right: r.right + fr2.left, top: r.top + fr2.top, bottom: r.bottom + fr2.top, width: r.width, height: r.height };
          break;
        }
      }
    }
    // elemen ukuran 0 tetap dihitung: beberapa situs (Google) nyembunyiin kolom aslinya di balik kotak pajangan
    var dx = x < r.left ? r.left - x : (x > r.right ? x - r.right : 0);
    var dy = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
    var dd = dx * dx + dy * dy;
    if (dd < bestD) { bestD = dd; best = all[i]; }
  }
  if (best && bestD <= 900) { best.focus(); return 'fokus-dekat'; }
  var pri = null;
  for (var j4 = 0; j4 < docs.length; j4++) { pri = docs[j4].querySelector('textarea[name="q"], input[name="q"], input[type="search"]'); if (pri) break; }
  if (pri && y < window.innerHeight * 0.6) { pri.focus(); return 'fokus-paksa'; }
  return 'bukan-kolom n=' + all.length + ' d=' + Math.round(bestD);
} catch (err) { return 'err'; }})(%X%, %Y%)`;

const wss = new WebSocket.Server({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/stream' || u.searchParams.get('token') !== TOKEN) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return;
  }
  const rawSid = u.searchParams.get('s') || 'default';
  req.cbSid = /^[a-zA-Z0-9_-]{1,32}$/.test(rawSid) ? rawSid : 'default';
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', async (ws, req) => {
  const sid = (req && req.cbSid) || 'default';
  if (!sessions.has(sid) && sessions.size >= MAX_SESI) {
    ws.send(JSON.stringify({ t: 'err', msg: 'server penuh (maks ' + MAX_SESI + ' HP barengan)' }));
    ws.close(); return;
  }
  const S = getSession(sid);
  if (S.client && S.client.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ t: 'err', msg: 'layar kamu lagi dipakai koneksi lain' }));
    ws.close(); return;
  }
  S.client = ws;
  console.log('[cb] klien tersambung:', sid, '(total sesi:', sessions.size + ')');
  const siap = (async () => {
    if (!S.pageSession) {
      await openPageSession(S);
    } else {
      S.fresh = false;
      try { await startCast(S); } catch (e) { }
    }
    ws.send(JSON.stringify({ t: 'ready', w: S.curW, h: S.curH, dsf: DSF, fresh: S.fresh }));
  })();
  siap.catch((e) => {
    try { ws.send(JSON.stringify({ t: 'err', msg: String(e && e.message || e) })); } catch (err) { }
    try { ws.close(); } catch (err) { }
  });
  ws.on('message', async (d, isBinary) => {
    try { await siap; } catch (e) { return; }
    if (isBinary) return;
    let m; try { m = JSON.parse(d.toString()); } catch (e) { return; }
    if (!S.pageSession || !cdp) return;
    try {
      if (m.t === 'resize') {
        const w = Math.max(200, Math.min(1200, m.w | 0));
        const h = Math.max(200, Math.min(2400, m.h | 0));
        if (w !== S.curW || h !== S.curH) {
          S.curW = w; S.curH = h;
          await cdp.send('Page.stopScreencast', {}, S.pageSession);
          await cdp.send('Emulation.setDeviceMetricsOverride',
            { width: S.curW, height: S.curH, deviceScaleFactor: DSF, mobile: true }, S.pageSession);
          await startCast(S);
          ws.send(JSON.stringify({ t: 'ready', w: S.curW, h: S.curH, dsf: DSF, fresh: S.fresh }));
          console.log('[cb] resize', sid, '->', S.curW, 'x', S.curH);
        }
      } else if (m.t === 'ping') {
        try { ws.send(JSON.stringify({ t: 'pong' })); } catch (e) { }
      } else if (m.t === 'nav') {
        const r = await cdp.send('Page.navigate', { url: m.url }, S.pageSession);
        S.fresh = false;
        console.log('[cb] navigate', sid, '->', JSON.stringify(r));
      } else if (m.t === 'tap') {
        const base = { x: m.x, y: m.y, button: 'left', clickCount: 1 };
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: m.x, y: m.y }, S.pageSession);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base }, S.pageSession);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base }, S.pageSession);
        await new Promise(r => setTimeout(r, 500));
        try {
          const expr = FOCUS_JS.replace('%X%', String(m.x | 0)).replace('%Y%', String(m.y | 0));
          const fr = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true }, S.pageSession);
          console.log('[cb] fokus', sid + ':', fr && fr.result ? fr.result.value : '?');
        } catch (e) { }
      } else if (m.t === 'wheel') {
        await cdp.send('Input.dispatchMouseEvent',
          { type: 'mouseWheel', x: m.x || S.curW / 2, y: m.y || S.curH / 2, deltaX: 0, deltaY: m.dy || 0 }, S.pageSession);
      } else if (m.t === 'text') {
        await cdp.send('Input.insertText', { text: m.text || '' }, S.pageSession);
      } else if (m.t === 'key') {
        const k = m.key || '';
        const vk = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[k] || 0;
        const base = { key: k, code: k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base }, S.pageSession);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, S.pageSession);
      } else if (m.t === 'back') {
        await cdp.send('Runtime.evaluate', { expression: 'history.back()' }, S.pageSession);
      } else if (m.t === 'reload') {
        await cdp.send('Page.reload', {}, S.pageSession);
      }
    } catch (e) { console.log('[cb] input error', e.message); }
  });
  ws.on('close', async () => {
    console.log('[cb] klien putus:', sid);
    if (S.client === ws) S.client = null;
    if (cdp && S.pageSession) {
      try { await cdp.send('Page.stopScreencast', {}, S.pageSession); } catch (e) { }
      // sesi halaman dipertahankan: reconnect HP yang sama balik ke halamannya
    }
  });
});

server.listen(PORT, () => console.log('[cb] cloudbrowser dengerin port', PORT));
