// Klien tes: sambung ke server, navigasi, simpan frame ke-3 sebagai JPEG.
const WebSocket = require('ws');
const fs = require('fs');

const url = process.argv[2] || 'ws://127.0.0.1:8090/stream?token=dev-token';
const target = process.argv[3] || 'https://example.com';
const ws = new WebSocket(url);
let frames = 0;

ws.on('open', () => console.log('terhubung'));
ws.on('message', (d, isBinary) => {
  if (isBinary) {
    frames++;
    console.log('frame', frames, d.length, 'bytes');
    fs.writeFileSync(__dirname + '/frame.jpg', d);
    if (frames === 1) {
      ws.send(JSON.stringify({ t: 'nav', url: target }));
      setTimeout(() => { console.log('selesai, frame terakhir disimpan'); ws.close(); process.exit(0); }, 5000);
    }
  } else {
    console.log('pesan:', d.toString());
  }
});
ws.on('error', (e) => { console.log('error', e.message); process.exit(1); });
setTimeout(() => { console.log('timeout, frame diterima:', frames); process.exit(frames > 0 ? 0 : 2); }, 45000);
