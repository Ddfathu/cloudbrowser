# cloudbrowser — Deploy ke Railway

Server browser awan gaya Puffin: Chrome Headless Shell jalan di server,
gambarnya (screencast CDP, JPEG) di-stream ke HP lewat WebSocket,
sentuhan/ketikan diteruskan balik. Satu sesi saja (RAM trial kecil).

## Yang sudah teruji lokal (2026-12-06 malam)
- Server ↔ Chrome CDP ↔ screencast jalan: frame JPEG diterima klien,
  dibuktikan dengan `frame.jpg` ("MODE CLOUD OK" ter-render).
- Navigasi, tap, scroll, ketik teks, tombol keyboard, back, reload:
  semua perintah sudah diimplementasikan di `server.js`.
- Belum teruji dengan internet beneran dari mesin lokal (egress VM
  dikunci proxy yang Chrome tolak) — di Railway Chrome dapat internet
  langsung, jadi itu bukan masalah di sana.

## Langkah deploy
1. Buat repo GitHub **Ddfathu/cloudbrowser** (Public) — lewat browser,
   karena GitHub App tidak bisa membuat repo.
2. Push isi folder ini (kecuali yang ada di `.dockerignore`).
3. Railway (akun **muse@dd2.cc.cd**, yang sedang login di d2browser):
   New Project → Deploy from GitHub repo → pilih `cloudbrowser`.
4. Di service Variables, set:
   - `CB_TOKEN` = isi `cb-token.txt` (file lokal, JANGAN di-commit).
5. Deploy. Railway memberi domain `*.up.railway.app`.
6. Tes dari sini: `node test-client.js "wss://<domain>/stream?token=<CB_TOKEN>" "https://example.com"`
   — frame yang diterima membuktikan render + internet Railway jalan.
7. Lanjut ke **Mode Cloud di d2browser** (layar stream + kolom URL +
   kirim sentuhan/ketik), memakai domain + token yang sama.

## Catatan biaya
- Trial Railway: $5 / 30 hari, dihitung per menit pemakaian RAM/CPU.
  Matikan service saat tidak dipakai (atau biarkan sleep) supaya
  kredit awet. Kalau habis, masih ada akun trial #1 (ddy@) dan #2
  (testingg@) — tapi itu perlu deploy ulang.
- Spek trial kecil: tetap 1 tab cloud, halaman berat bisa ngelag.
