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

## Kontrol jarak jauh (Stream Deck / Bitfocus Companion)

Aplikasi desktop membuka API HTTP di port 7070 untuk jaringan lokal. Contoh:

- `http://IP-PC:7070/api/take` · `auto` · `next` · `prev` · `out` · `clear` · `update`
- `http://IP-PC:7070/api/scene?n=3` (TAKE cue ke-3 rundown) · `cue?n=3` (muat ke Preview)
- `http://IP-PC:7070/api/goal_a` · `goal_b` · `bump?text=GOAL!` · `clock` · `person_next`
- `http://IP-PC:7070/api/set?name=Budi&title=Host` atau `set?scoreA=2&scoreB=1`

Di Companion pakai modul **Generic HTTP**, aksi GET ke alamat di atas. Daftar lengkap: `http://IP-PC:7070/api`.
