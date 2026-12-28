# InvoiceKU — Design System (MASTER)

> Sumber kebenaran tampilan InvoiceKU. Implementasi: `src/styles/tokens.css` (token) dan
> `src/styles/app.css` (kerangka AppLayout + komponen bersama).
> Dibuat 2026-12-27 dari generator ui-ux-pro-max, lalu **disesuaikan dengan brief liquid glass**.
> Bila keduanya bertabrakan, brief yang menang (lihat "Yang ditolak dari generator").

## Arah
Liquid glass yang tenang dan mahal. Permukaan tembus pandang berlapis di atas latar yang dalam,
cahaya lembut di belakangnya, isi tetap tajam. Gerak nyaris tak terasa.

## Aturan kaca
**Boleh kaca:** sidebar, topbar, nav bawah ponsel, lembar menu, modal, dropdown, popover,
tooltip, kartu ringkasan dashboard, latar halaman login.
**Dilarang kaca:** tabel & barisnya, input/textarea/select, blok nominal rupiah, area cetak
invoice/kwitansi. Permukaan data = `var(--surface)` padat, satu warna.

Maksimal dua lapis kaca bertumpuk. Jangan pasang `backdrop-filter` pada elemen berulang.

### Resep
| Token | Terang | Gelap |
|---|---|---|
| `--glass-blur` | `blur(20px) saturate(1.4)` | sama |
| `--glass-bg` (kaca terbuka) | `rgba(255,255,255,.62)` | `rgba(255,255,255,.07)` |
| `--glass-tint` (kaca kerangka) | `rgba(245,246,249,.80)` | `rgba(11,14,23,.88)` |
| `--glass-sheen` | `rgba(255,255,255,.62)` | `rgba(255,255,255,.06)` |
| `--glass-edge` | `rgba(15,20,34,.08)` | `rgba(255,255,255,.12)` |
| `--glass-edge-top` (cahaya atas) | `rgba(255,255,255,.90)` | `rgba(255,255,255,.18)` |
| `--glass-shadow` | `0 8px 32px rgba(15,20,34,.06)` | `0 8px 32px rgba(0,0,0,.28)` |
| `--glass-fallback` | `#fbfbfd` | `#161a26` |

Kelas utilitas:
- `.kaca`: kaca terbuka. Di belakangnya hanya latar (sidebar).
- `.kaca-padat`: kaca kerangka. Konten bergulir di belakangnya (topbar, nav ponsel, lembar menu,
  modal), jadi dipadatkan dengan rona dasar `--glass-tint` supaya lolos kontras.
- Tanpa dukungan `backdrop-filter`: kaca jadi `--glass-fallback` padat.

Radius: panel/modal 16, kartu 12, tombol/input 8.

### Latar yang dibiaskan
`.latar-bias` (fixed, z-index -1): tiga radial lembut tidak simetris. Aksen di kiri atas,
pendamping teal di kanan atas, aksen tipis di bawah. Latar aplikasi statis. Gerak hanya
di halaman login (React Bits, tahap 5).

## Warna
**Aksen tunggal: indigo InvoiceKU** (`#4a3fe0` terang; `#6a60f5` isi tombol / `#a39eff` teks di gelap).
Alasan: indigo sudah jadi identitas InvoiceKU (logo "B", favicon, menu aktif, tombol utama). Ungu
`#7c3aed`/`#6b5ced` pada gradien, oranye tombol penagihan otomatis, dan biru `#4f46e5` di
BaseLayout dihapus sebagai aksen. Teal `#2a9bb8` hanya dipakai sebagai cahaya latar, tidak
sebagai warna UI.

Aksen hanya untuk: tombol utama, tautan, menu aktif, fokus input, cahaya latar.

Netral (abu dingin), terang → gelap:
| Peran | Terang | Gelap |
|---|---|---|
| `--bg` | `#f5f6f9` | `#0b0e17` |
| `--surface` (data) | `#ffffff` | `#121725` |
| `--surface-2` | `#f8f9fb` | `#161c2c` |
| `--surface-3` | `#f0f2f6` | `#1b2234` |
| `--line` | `#e3e6ee` | `#252d40` |
| `--line-kuat` | `#cfd4df` | `#343d54` |
| `--muted` | `#5b6475` | `#9aa3b7` |
| `--ink-2` | `#3d4657` | `#b7bfd0` |
| `--ink` | `#0f1422` | `#e9ecf4` |

Status, pil kecil berlatar tipis, teredam:
| Status | Teks terang / latar | Teks gelap / latar |
|---|---|---|
| Lunas (`--ok`) | `#0a6f4b` / `#e7f3ef` | `#6fd3a9` / `#182f34` |
| Jatuh tempo (`--bad`) | `#a8293e` / `#faebee` | `#f4919f` / `#312331` |
| Menunggu verifikasi (`--warn`) | `#8a5507` / `#f6eee2` | `#e8bb72` / `#2f2b2a` |
| Belum lunas / terkirim (`--info`) | aksen / `#edecfc` | aksen / `#22244a` |

Alias lama (`--brand`, `--green`, `--red`, `--orange`, `--canvas`, `--shadow`, …) dipetakan ke
token baru di `tokens.css` supaya halaman yang belum disisir tetap konsisten.

## Tipografi
Inter (satu keluarga), bobot 400 / 500 / 600 saja.
| Peran | Ukuran / bobot | Tinggi baris |
|---|---|---|
| Judul halaman | 28 / 600 (20 di ponsel) | 1.25 |
| Judul bagian | 16 / 600 | 1.25 |
| Isi | 14 / 400 | 1.5 |
| Label | 12 / 400–500 | 1.5 |
Skala hanya 12, 14, 16, 20, 28. Nominal, tanggal, nomor invoice, dan rekening memakai
`font-variant-numeric: tabular-nums` (otomatis di `.table td`, `.badge`, `.sum`, `.num`).

## Jarak
Hanya 4, 8, 12, 16, 24, 32, 48 (`--s-1` … `--s-7`). Jarak antarkelompok lebih besar daripada
jarak di dalam kelompok.

## Tabel & form
- Tabel padat. Header 12/500 kapital, letter-spacing .06em, latar `--surface-2`.
- Baris 44px, pemisah 1px, tanpa warna selang-seling. Kolom angka `.kanan` (rata kanan).
- Input 40px, radius 8, garis 1px, latar padat. Fokus: garis aksen 2px (1px border + 1px
  ring) dan halo 4px sangat tipis.

## Ikon
SVG garis (gaya Lucide) lewat `src/components/Ikon.astro`. Tidak ada emoji atau glyph Unicode
sebagai ikon antarmuka.

## Gerak, performa, cetak
- Transisi 150–200ms, hanya warna/garis. Tidak ada translate saat hover.
- `prefers-reduced-motion`: semua animasi & transisi berhenti.
- `@media print`: kaca, blur, cahaya latar, bayangan dimatikan; putih bersih, teks hitam.

## Kontras (uji latar terburuk)
Teks terang di atas kaca diuji terhadap latar paling terang yang bisa lewat di belakangnya
(putih `#ffffff`). Teks gelap diuji terhadap latar paling gelap (`#0f1422`). Angka terendah
per permukaan (minimal 4.5:1):

| Permukaan | ink | ink-2 | muted | aksen |
|---|---|---|---|---|
| Gelap: sidebar | 10.58 | 6.78 | 4.94 | 5.30 |
| Gelap: topbar | 9.97 | 6.38 | 4.65 | 4.99 |
| Gelap: nav bawah | – | 6.38 | 4.65 | 4.99 |
| Gelap: lembar menu | 11.34 | 7.26 | 5.30 | 5.68 |
| Gelap: modal | 12.65 | 8.10 | 5.91 | 6.33 |
| Terang: sidebar | 16.86 | 8.72 | 5.47 | 6.26 |
| Terang: topbar | 15.32 | 7.92 | 4.97 | 5.69 |
| Terang: nav bawah | – | 7.92 | 4.97 | 5.69 |
| Terang: lembar menu | 15.51 | 8.02 | 5.03 | 5.76 |
| Terang: modal | 15.26 | 7.89 | 4.95 | 5.67 |

Bila nilai alpha kaca diubah, uji ulang. Dua permukaan yang semula gagal (topbar & nav gelap
dengan alpha .80, muted di sidebar gelap) sudah dipadatkan.

## Yang ditolak dari generator ui-ux-pro-max
Generator menyarankan "Minimalism & Swiss" dengan palet navy `#1E3A5F` + aksen hijau `#059669`
+ sekunder biru `#2563EB`. Palet itu ditolak karena melanggar aturan satu aksen dan bertentangan
dengan identitas indigo InvoiceKU. Yang diambil: font Inter, larangan emoji sebagai ikon,
reduced-motion, kontras 4.5:1, transisi 150–300ms.

## Keputusan penyisiran (tahap 4)
- **/admin memakai aksen teal** (`html.permukaan-admin`: `#0f766e` terang, `#0d7a71` tombol / `#5ee0d0`
  teks di gelap). Ini penanda "Super Admin" yang sengaja dibedakan agar tidak tertukar dengan aplikasi
  perusahaan. Di /admin teal menjadi satu-satunya aksen; ungu `--brand-2` dihapus. Kontras: tombol
  5.47 / 5.20, teks aksen di topbar terburuk 4.57 (terang) / 7.32 (gelap).
- **Kartu ringkasan berisi nominal → padat.** Aturan "nominal tidak di atas kaca" mengalahkan "kartu
  ringkasan boleh kaca". Kaca tetap di kerangka, modal, laci, dan portal pelanggan (sambutan).
- **Halaman auth selalu gelap** (login, lupa sandi, setup, mulai): latar berlapis + kartu `.kaca-padat`.
  Slot `latar` di AuthLayout disiapkan untuk latar cahaya React Bits (tahap 5).
- **Portal staff**: tanpa pilihan tersimpan tetap mengikuti tema OS, kini lewat kelas `.gelap`.
- **Berkas gaya**: `tokens.css` (semua permukaan), `app.css` (AppLayout + komponen bersama),
  `admin.css` (tambahan /admin), `portal.css` (staff/absen).
- **Tidak disentuh (dokumen cetak)**: CetakLayout, halaman `*/cetak`, KopSurat, TandaTangan,
  UraianItem, RincianPph, SlipGaji. Hanya glyph tombol 🖨/⬇ di toolbar layar yang diganti SVG.

## React Bits (tahap 5)
- Satu komponen: **DotGrid** (`src/components/DotGrid.tsx`, dari `@react-bits/DotGrid-TS-CSS`, tanpa
  dependensi tambahan). Hanya di `src/pages/login.astro`, lewat slot `latar` AuthLayout, `client:visible`.
- Riwayat: Aurora dicoba dulu, lalu ditolak karena terasa "AI slop" (gumpalan gradien). Kandidat lain yang
  dibandingkan di halaman pratinjau: Threads, LineWaves, RippleGrid, Noise, Topography. DotGrid dipilih.
- Setelan: titik 2px, jarak 22px, warna dasar #2a3146, aktif #6a60f5 (aksen), jangkauan kursor 110px,
  tanpa glow, tanpa kejut klik, tanpa intro, dpr 1.
- Reduced-motion: diam. Berhenti saat tab tersembunyi / tidak terlihat. Lapisan latar `pointer-events:none`,
  posisi fixed (tidak menggeser tata letak). Kontras kartu tetap dijamin oleh `.kaca-padat`.
- Biaya: login memuat ±237 KB JS mentah / ±76 KB gzip (DotGrid 13 KB + runtime React 216 KB).
  Halaman lain tetap tanpa React.

## Latar & topbar aplikasi invoiceku (keputusan 2026-12-27)
- Berlaku hanya di AppLayout lewat `html.permukaan-invoiceku` (aturan di akhir `src/styles/app.css`).
  /admin dan portal staff tidak berubah.
- **Latar:** kisi titik halus 22px (titik 1px, `--pola` .16), memudar ke bawah; pendar warna dimatikan.
  Senada dengan DotGrid di halaman login. Dibandingkan dengan: titik+pendar, kisi garis, polos,
  kaca-cair polos, kaca-cair-senja, kaca-cair-bentuk, dan pendar lama.
- **Topbar liquid glass:** blur 24px + saturate 1.8, kilau tepi gradien (terang di kiri-atas & kanan-bawah,
  digambar lewat `::before` dengan mask), satu bayangan lembut, melayang (margin 12, radius 16) di layar
  ≥ 641px; di ponsel tetap menempel. Sidebar tetap resep `.kaca` biasa.
- Kepadatan topbar .90 (terang) / .86 (gelap). Kontras terhadap konten terburuk di belakangnya:
  teks abu 4.59 / 5.03, teks utama 14.16 / 10.77, aksen 5.26 / 5.39.
