# Dioverlay Desktop

Aplikasi PC untuk Dioverlay. Isinya sama dengan versi web, ditambah output langsung ke perangkat:

- **Blackmagic DeckLink / UltraStudio** (SDI/HDMI out): Fill, Internal key, atau Key & Fill di 2 output SDI. Butuh driver Blackmagic Desktop Video.
- **NDI** asli dengan transparansi, tanpa OBS. Muncul di vMix, OBS, TriCaster, NDI Studio Monitor.
- **Layar / port HDMI** mana pun, layar penuh (hitam, hijau, fill, key).
- **Browser Source lewat jaringan**: PC lain membuka `http://IP-PC-ini:7070/#output` dan ikut sinkron.

## Unduh
Installer Windows dibuat otomatis di GitHub Actions setiap ada perubahan, dan muncul di halaman **Releases** repo.

## Jalankan dari source
```
cd desktop
npm install
npm start
```
