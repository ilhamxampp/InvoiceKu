# InvoiceKU

**Sistem Informasi Manajemen Tagihan Piutang Usaha Berbasis Website dengan Pengingat Otomatis via WhatsApp**

InvoiceKU membantu usaha mencatat pelanggan, menerbitkan invoice berkop perusahaan, mencatat dan memverifikasi pembayaran (termasuk cicilan dan potongan PPh), menerbitkan kwitansi, mengirim pengingat tagihan lewat WhatsApp, serta memantau piutang lewat dashboard dan laporan.

> **Catatan akademik.** Repository ini adalah salinan ruang lingkup **penagihan** dari sebuah aplikasi, disiapkan untuk keperluan akademik (tugas mata kuliah Rekayasa Perangkat Lunak, Universitas AMIKOM Yogyakarta). Modul di luar ruang lingkup penagihan sengaja tidak disertakan. **Seluruh data di dalamnya bersifat fiktif**: nama perusahaan, pelanggan, alamat, NPWP, nomor rekening, nomor telepon, email, dan nominal tagihan adalah karangan. Repository ini tidak memuat kredensial, basis data, maupun data milik pihak mana pun.

## Fitur

- **Autentikasi & hak akses** — login dengan kata sandi ter-hash (bcrypt), sesi berbasis cookie, log percobaan login. Tiga peran:
  - **Master Admin** — seluruh fitur, termasuk kop perusahaan, integrasi WhatsApp, dan kelola pengguna.
  - **Admin** — operasional harian: pelanggan, invoice, pembayaran & verifikasi, pengingat, laporan.
  - **Pelanggan** — **tidak memiliki akun**. Pelanggan membuka tagihannya lewat **tautan portal bertoken** yang dikirim melalui WhatsApp/email. Ini sesuai rancangan ERD, di mana entitas PELANGGAN tidak memiliki atribut kata sandi.
- **Manajemen pelanggan** — tambah, lihat, cari, ubah, hapus (penghapusan diblok bila pelanggan masih punya tagihan aktif).
- **Manajemen invoice** — item barang & jasa, satuan, jumlah set, PPN otomatis (bawaan 11%, tidak berlaku untuk perusahaan non-PKP), terbilang, batal, dan hapus permanen dengan konfirmasi nomor.
- **Invoice PDF & kwitansi** — dokumen berkop perusahaan, dapat dicetak atau diunduh sebagai PDF (Chrome headless).
- **Pencatatan & verifikasi pembayaran** — pembayaran penuh atau bertahap (cicilan), potongan PPh (persen atau nominal), nota kredit untuk kelebihan bayar. Setiap pembayaran berstatus **Menunggu Verifikasi → Terverifikasi / Ditolak**; sisa tagihan baru berkurang dan invoice baru menjadi **Lunas** setelah pembayaran diverifikasi. Kwitansi hanya terbit untuk pembayaran terverifikasi.
- **Pelacakan status tagihan** — Lunas, Belum Lunas, Jatuh Tempo (invoice lewat jatuh tempo ditandai otomatis oleh penjadwal).
- **Pengingat WhatsApp** — kirim/kirim ulang invoice per pelanggan, pengingat massal "Tagih semua yang belum lunas" (dengan jeda 72 jam agar tidak dikirim ganda), antrean dengan percobaan ulang, dan **log pengiriman**.
- **Dashboard & laporan** — total piutang, uang masuk (pembayaran terverifikasi), umur piutang, invoice terlambat, rekap per bulan, filter laporan per periode.
- **Pengaturan identitas perusahaan** — kop (nama, logo, alamat, NIB, NPWP, status PKP), penanda tangan, penomoran dokumen, rekening tujuan transfer, dan token WhatsApp Gateway (disimpan terenkripsi).

### Belum selesai

- **Penjadwal pengingat otomatis H-3 / Hari-H / H+3 belum diimplementasikan.** Saat ini pengingat dikirim manual per invoice atau massal lewat tombol "Tagih semua yang belum lunas" di menu Pengaturan → Otomasi. Penjadwal yang ada hanya menandai invoice yang lewat jatuh tempo.
- Validasi bahwa tanggal jatuh tempo tidak lebih awal dari tanggal invoice belum ada (tercatat sebagai temuan pengujian).

## Teknologi

- [Astro 5](https://astro.build) (server-side rendering) + adaptor Node.js
- SQLite melalui [better-sqlite3](https://github.com/WiseLibs/better-sqlite3), skema lewat migrasi berversi (`src/lib/migrations.ts`)
- TypeScript, Zod (validasi form), bcryptjs (hash kata sandi)
- puppeteer-core + Chrome/Chromium untuk ekspor PDF
- Fonnte sebagai WhatsApp Gateway (opsional; tanpa token berjalan dalam mode simulasi)

## Instalasi & menjalankan

Prasyarat: **Node.js 20 atau lebih baru** dan npm. Untuk ekspor PDF dibutuhkan Google Chrome/Chromium terpasang.

```bash
git clone https://github.com/ilhamxampp/InvoiceKu.git
cd InvoiceKu
npm install
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
npm run seed                # isi data demo fiktif ke data/invoiceku.db
npm run dev                 # buka http://localhost:4321
```

Perintah lain:

| Perintah | Fungsi |
|---|---|
| `npm run dev` | Server pengembangan (data demo juga dibuat otomatis bila basis data kosong) |
| `npm run build` lalu `npm start` | Build dan jalankan versi produksi (port 4321, ubah dengan `PORT=...`) |
| `npm run seed -- --reset` | Hapus basis data lokal lalu isi ulang data demo |
| `npm run check` | Pemeriksaan tipe TypeScript/Astro |
| `npm run test:unit` | Unit test fungsi terbilang (butuh Node.js 23+, yang bisa menjalankan berkas `.ts` langsung) |

Bila server dijalankan di port selain 4321, isi `PDF_BASE_URL` (mis. `http://127.0.0.1:8080`) di `.env` agar ekspor PDF berfungsi.

### Keamanan pengiriman WhatsApp

Secara bawaan aplikasi berjalan dalam **mode simulasi** (`NOTIFY_MODE=mock`): pesan WhatsApp dan email dirender lengkap lalu dicatat di log pengiriman (menu Pengaturan → Otomasi) dan konsol server, **tetapi tidak dikirim**. Pengiriman sungguhan hanya terjadi bila `NOTIFY_MODE=live` **dan** token gateway diisi. Nomor telepon pada data demo memakai format telepon tetap (0274-555-xxxx) yang ditolak oleh validasi nomor WhatsApp, sehingga tidak mungkin terkirim ke nomor milik orang lain.

## Akun demo

Dibuat oleh `npm run seed` (kata sandi tersimpan sebagai hash bcrypt di basis data):

| Peran | Email | Kata sandi |
|---|---|---|
| Master Admin | `master@contohsejahtera.test` | `Master#2026` |
| Admin | `admin@contohsejahtera.test` | `Admin#2026` |
| Pelanggan | — (tanpa akun) | buka `http://localhost:4321/portal/demo-pt-nusantara-demo` |

Data demo berisi 1 perusahaan (PT Contoh Sejahtera), 8 pelanggan, 12 invoice dengan status beragam (draf, terkirim, sebagian, lunas, jatuh tempo, dibatalkan), beberapa pembayaran (terverifikasi, menunggu verifikasi, ditolak), dan catatan pengingat dalam mode simulasi.

Kata sandi demo hanya untuk mesin lokal. Jangan memakai akun demo pada server yang dapat diakses publik.

## Struktur singkat

```
src/
  lib/          logika bisnis (db.ts), migrasi skema, hak akses, notifikasi, PDF, seed
  pages/        halaman & endpoint API (Astro)
  components/   komponen UI bersama
  layouts/      tata letak aplikasi, halaman login, dan cetak
scripts/        seed data demo & unit test
```

## Tim

Muhammad Ilham Razaq (24.12.3318) · Sherly Meisya Maharani (24.12.3301) · Fabellia Nurhasna Alya Susanto (24.12.3279)
Dosen pengampu: Agung Nugroho, S.Kom., M.Kom — Universitas AMIKOM Yogyakarta, 2026/2027.
