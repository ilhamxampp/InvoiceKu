# InvoiceKU

**Sistem Informasi Manajemen Tagihan Piutang Usaha Berbasis Website dengan Pengingat Otomatis via WhatsApp**

InvoiceKU membantu usaha mengelola penagihan (pelanggan, invoice berkop, pembayaran dan verifikasinya, kwitansi, pengingat WhatsApp, laporan piutang), kepegawaian (karyawan, gaji bulanan, tunjangan, pinjaman dan cicilan, cuti), serta absensi dan pekerjaan lapangan (penugasan, aktivitas harian, tiket) dalam satu aplikasi.

> **Catatan akademik & data.** Repository ini adalah salinan demo untuk keperluan akademik (tugas mata kuliah Rekayasa Perangkat Lunak, Universitas AMIKOM Yogyakarta). **Seluruh data di dalamnya fiktif**: nama perusahaan, orang, pelanggan, alamat, NPWP, NIB, nomor rekening, nomor telepon/WhatsApp, email, dan nominal adalah karangan. Repository ini tidak memuat kredensial, basis data, berkas unggahan, maupun data milik pihak mana pun. Semua integrasi keluar (WhatsApp, email, Moota) **mati secara bawaan**.

## Tiga permukaan aplikasi

| Permukaan | Untuk | Alamat lokal |
|---|---|---|
| **Aplikasi utama** | Pemilik, admin, staf penagihan: pelanggan, invoice, pembayaran, laporan, mutasi bank, karyawan & gaji | <http://localhost:4321> |
| **Portal platform** (`/admin`) | Super admin yang mengelola semua perusahaan: data perusahaan, template WhatsApp, integrasi, gaji, cuti, pinjaman, akses | <http://localhost:4321/admin> |
| **Portal staff** | Karyawan: absensi, riwayat kehadiran, penugasan, aktivitas, tiket, cuti, pinjaman | <http://staff.localhost:4321> |

Portal staff dikenali dari awalan nama host (`staff.` atau `absen.`), sama seperti di server sungguhan. Peramban modern (Chrome, Edge, Firefox) sudah mengarahkan `*.localhost` ke komputer sendiri, jadi **tidak perlu mengubah berkas hosts** maupun kode. `absen.localhost` diteruskan ke halaman absensi di `staff.localhost`.

## Fitur

- **Autentikasi & hak akses** — kata sandi ter-hash (bcrypt), sesi berbasis cookie, log login. Peran perusahaan: Master (super admin perusahaan), Pemilik, Admin, Staf (diarahkan ke portal staff), NOC dan Teknisi (lihat saja). Peran platform: Super admin utama, Super admin, Owner. Pelanggan **tidak memiliki akun**; ia membuka tagihan lewat tautan portal bertoken.
- **Penagihan** — pelanggan, penawaran, invoice (barang & jasa, PPN, jumlah set, terbilang), invoice berulang, nota kredit, arsip & hapus lunak.
- **Pembayaran dengan verifikasi** — pembayaran penuh atau bertahap dan potongan PPh. Setiap pembayaran berstatus **Menunggu verifikasi → Terverifikasi / Ditolak**; sisa tagihan baru berkurang dan kwitansi baru terbit setelah diverifikasi.
- **Pengingat & otomasi** — kirim invoice, pengingat massal, antrean dengan percobaan ulang, log pengiriman.
- **Mutasi bank** — penerimaan mutasi dari webhook Moota (dengan verifikasi tanda tangan HMAC) dan pencocokan ke invoice.
- **Dashboard & laporan** — piutang, uang masuk, umur piutang, rekap per bulan.
- **Kepegawaian** — data karyawan, divisi, kantor, gaji bulanan otomatis (gaji pokok, tunjangan, bonus, potongan cicilan), slip gaji, pinjaman & kasbon dengan cicilan, cuti dengan alur persetujuan.
- **Portal staff** — absensi masuk/pulang berlokasi, riwayat kehadiran, penugasan & progres, aktivitas harian, tiket, pengajuan cuti dan pinjaman.

## Teknologi

- [Astro 5](https://astro.build) (server-side rendering) + adaptor Node.js
- SQLite melalui [better-sqlite3](https://github.com/WiseLibs/better-sqlite3), skema lewat migrasi berversi (`src/lib/migrations.ts`)
- TypeScript, bcryptjs, sistem token desain sendiri (`src/styles/tokens.css`, `src/styles/app.css`, ikon SVG `src/components/Ikon.astro`)
- puppeteer-core + Chrome/Chromium untuk ekspor PDF (opsional)

## Menjalankan di komputer sendiri

**Prasyarat:** Node.js **20 atau lebih baru** (diuji dengan Node 24) dan npm. Tidak perlu berkas `.env`.

```bash
git clone https://github.com/ilhamxampp/InvoiceKu.git
cd InvoiceKu
npm install
npm run seed -- --reset   # buat basis data demo di data/invoiceku.db
npm run dev               # http://localhost:4321
```

- `npm run seed` mengisi basis data hanya bila masih kosong; `npm run seed -- --reset` menghapus basis data lokal lalu mengisinya ulang. Tanpa langkah ini pun, server pengembangan mengisi data demo sendiri saat menemukan basis data kosong.
- Tanggal pada data demo dihitung dari hari ini (absensi satu bulan terakhir, invoice jatuh tempo, gaji bulan lalu & bulan ini), jadi demo selalu terlihat segar setelah `--reset`.
- Basis data, log, dan berkas unggahan berada di `data/`, yang tidak pernah masuk git.
- Perintah lain: `npm run build` lalu `npm start` (mode produksi), `npm run test:unit`, `npm run test:gaji`, `npm run uji:moota` (uji verifikasi webhook Moota secara offline dengan data contoh dan secret palsu).

### Integrasi keluar: mati secara bawaan

- **WhatsApp (Fonnte / gateway) dan email** hanya benar-benar dikirim bila `NOTIFY_MODE=live`. Tanpa itu, setiap pesan **dicatat utuh ke `data/log-pesan.log`** dan ditandai *SIMULASI* di log pengiriman aplikasi.
- Nomor WhatsApp di data demo sengaja **tidak valid** (format telepon tetap `0274-555-xxxx` atau awalan `0000-`), sehingga ditolak sistem walaupun mode live dinyalakan.
- **Moota** tidak pernah dipanggil dari aplikasi; webhook masuk ditolak kecuali `MOOTA_ENABLED=true` dan secret diatur. Mutasi bank di data demo dimasukkan langsung oleh seed.
- Pencadangan basis data terjadwal dinonaktifkan di salinan ini.
- Daftar seluruh variabel lingkungan (nama saja, tanpa nilai) ada di `.env.example`.

## Akun demo

Semua kata sandi tersimpan sebagai hash bcrypt; nilai di bawah hanya untuk data demo lokal.

**Aplikasi utama** — <http://localhost:4321/login> (PT Contoh Sejahtera)

| Peran | Email | Kata sandi |
|---|---|---|
| Master (super admin perusahaan) | `master@contohsejahtera.test` | `Master#2026` |
| Pemilik | `pemilik@contohsejahtera.test` | `Pemilik#2026` |
| Admin | `admin@contohsejahtera.test` | `Admin#2026` |
| Staf (diarahkan ke portal staff) | `staf@contohsejahtera.test` | `Staf#2026` |
| NOC (lihat saja) | `noc@contohsejahtera.test` | `Noc#2026` |
| Teknisi (lihat saja) | `teknisi@contohsejahtera.test` | `Teknisi#2026` |
| Pemilik CV Rekaan Mandiri | `pemilik@rekaanmandiri.test` | `Pemilik#2026` |
| Pemilik PT Fiktif Nusantara Jaya | `pemilik@fiktifnusantara.test` | `Pemilik#2026` |

**Portal platform** — <http://localhost:4321/admin/login>

| Peran | Email | Kata sandi |
|---|---|---|
| Super admin utama | `superadmin@invoiceku.test` | `Super#2026` |
| Super admin | `platform.admin@invoiceku.test` | `Platform#2026` |
| Owner | `platform.owner@invoiceku.test` | `Owner#2026` |

**Portal staff** — <http://staff.localhost:4321/login>

| Peran | Email | Kata sandi |
|---|---|---|
| Karyawan | `dewi.lestari@contohsejahtera.test` | `Karyawan#2026` |
| Karyawan lain (15 orang, lihat menu Karyawan) | email masing-masing | `Karyawan#2026` |
| Penyetuju cuti / pengelola | `master@contohsejahtera.test` | `Master#2026` |

**Portal pelanggan** (tanpa akun): <http://localhost:4321/portal/demo-pt-nusantara-demo>

### Isi data demo

3 perusahaan fiktif beserta pemiliknya; 15 karyawan (jabatan, gaji pokok, tunjangan, rekening karangan); 12 pelanggan; 20 invoice berstatus campuran (draf, terkirim, sebagian, lunas, jatuh tempo, batal); 12 pembayaran (terverifikasi, menunggu, ditolak) dan catatan pengingat; penawaran dan invoice berulang; absensi satu bulan; pengajuan cuti berstatus campuran; pinjaman dan kasbon beserta cicilannya; tiket, tugas, dan aktivitas harian; mutasi bank; gaji bulan lalu (dibayar) dan bulan ini.

## Struktur singkat

```
src/
  lib/          logika bisnis (db.ts), migrasi skema, hak akses, notifikasi, gaji, absensi, seed
  pages/        halaman & endpoint API: aplikasi utama, admin/ (platform), staff/ (portal staff)
  components/   komponen UI bersama
  layouts/      AppLayout, AdminLayout, PortalLayout, AuthLayout, CetakLayout
  styles/       tokens.css (token desain) & app.css (gaya dasar)
scripts/        seed data demo, uji unit, uji webhook Moota offline
```

## Tim

Muhammad Ilham Razaq (24.12.3318) · Dini Evri Rahmalia (24.12.3235) · Fabellia Nurhasna Alya Susanto (24.12.3279)
