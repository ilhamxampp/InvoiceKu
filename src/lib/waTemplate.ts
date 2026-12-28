import './env';
import { db } from './sqlite';
import { uid, now, audit } from './db';
import { GalatKolom } from './formPintar';

/**
 * Template pesan WhatsApp OTOMATIS per perusahaan — diatur Owner (dan super admin utama) di
 * dashboard admin (/admin/wa/otomatis). Baris di wa_template_otomatis hanya ada bila sudah
 * diubah; selain itu dipakai template bawaan di bawah. Variabel ditulis $nama, $tanggal, dst.;
 * variabel yang tidak dikenal dibiarkan apa adanya supaya salah ketik terlihat di pesan uji.
 *
 * Pengiriman tetap di tempat masing-masing (absen, persetujuan, info login, scheduler ulang
 * tahun, antrean invoice berulang) — modul ini hanya menyediakan isi pesan & saklar aktif.
 */

export type JenisWa =
  | 'absen_masuk' | 'absen_pulang' | 'absen_bonus' | 'ulang_tahun'
  | 'cuti_disetujui' | 'cuti_ditolak' | 'pinjaman_disetujui' | 'pinjaman_ditolak' | 'cicilan_lunas' | 'cicilan_ditolak'
  | 'info_login_baru' | 'info_login_ulang' | 'invoice_berulang';

type Definisi = {
  jenis: JenisWa; grup: string; label: string; kapan: string; bawaan: string;
  variabel: [string, string][];
  /** false = tidak bisa dimatikan (mis. info login — kata sandi harus sampai ke karyawan). */
  bisaDimatikan: boolean;
  contoh: Record<string, string>;
};

const V_NAMA: [string, string] = ['$nama', 'nama panggilan karyawan (atau nama lengkap)'];
const V_PERUSAHAAN: [string, string] = ['$perusahaan', 'nama perusahaan'];
const V_CATATAN: [string, string] = ['$catatan', 'catatan dari pemberi keputusan (kosong bila tidak ada)'];

export const DEFINISI_WA: Definisi[] = [
  {
    jenis: 'absen_masuk', grup: 'Absensi', label: 'Balasan absen masuk', kapan: 'Dikirim ke karyawan tepat setelah ia absen masuk di staff.invoiceku.test.',
    bawaan: 'Halo $nama, hari ini tanggal $date anda sudah absen. Posisi absen: $posisi.',
    variabel: [V_NAMA, ['$date', 'tanggal absen, dd/mm/yyyy'], ['$jam', 'jam absen beserta zona, mis. 08:15 WITA'], ['$posisi', 'nama kantor, atau "Lapangan" beserta tautan peta'], ['$jenis', 'Masuk / Pulang'], V_PERUSAHAAN],
    bisaDimatikan: true, contoh: { nama: 'Budi', date: '07/11/2026', jam: '08:15 WITA', posisi: 'Kantor Pusat', jenis: 'Masuk', perusahaan: 'CV Contoh' },
  },
  {
    jenis: 'absen_pulang', grup: 'Absensi', label: 'Balasan absen pulang', kapan: 'Dikirim ke karyawan tepat setelah ia absen pulang.',
    bawaan: 'Halo $nama, hari ini tanggal $date anda sudah absen. Posisi absen: $posisi.',
    variabel: [V_NAMA, ['$date', 'tanggal absen, dd/mm/yyyy'], ['$jam', 'jam absen beserta zona'], ['$posisi', 'nama kantor, atau "Lapangan" beserta tautan peta'], ['$jenis', 'Masuk / Pulang'], V_PERUSAHAAN],
    bisaDimatikan: true, contoh: { nama: 'Budi', date: '07/11/2026', jam: '17:05 WITA', posisi: 'Kantor Pusat', jenis: 'Pulang', perusahaan: 'CV Contoh' },
  },
  {
    jenis: 'absen_bonus', grup: 'Absensi', label: 'Absen masuk + bonus absen',
    kapan: 'Dikirim ke karyawan setelah absen masuk bila perusahaan memberi bonus absen (Pengaturan perusahaan → Bonus absen > Rp 0). Menggantikan "Balasan absen masuk" untuk absen itu. Gagal kirim tidak membatalkan absen.',
    bawaan: 'Halo $nama, absen masuk Anda tercatat pada $date pukul $jam.\nBonus absen hari ini: $bonus.\nAkumulasi bonus absen $bulan: $akumulasi ($hari hari).\n\nBonus absen dibayarkan bersama gaji bulanan, tidak dicairkan terpisah.',
    variabel: [V_NAMA, ['$date', 'tanggal absen, dd/mm/yyyy'], ['$jam', 'jam absen beserta zona, mis. 08:15 WITA'], ['$bonus', 'bonus absen yang baru masuk, mis. Rp 5.000'], ['$akumulasi', 'total bonus absen bulan berjalan'], ['$hari', 'jumlah hari absen yang sudah dapat bonus bulan ini'], ['$bulan', 'periode gaji, mis. Desember 2026'], ['$posisi', 'nama kantor, atau "Lapangan" beserta tautan peta'], V_PERUSAHAAN],
    bisaDimatikan: true, contoh: { nama: 'Budi', date: '07/11/2026', jam: '08:15 WITA', bonus: 'Rp 5.000', akumulasi: 'Rp 90.000', hari: '18', bulan: 'November 2026', posisi: 'Kantor Samarinda', perusahaan: 'CV Contoh' },
  },
  {
    jenis: 'ulang_tahun', grup: 'Ulang tahun', label: 'Ucapan ulang tahun', kapan: 'Dikirim otomatis sekali pada tanggal lahir karyawan (data karyawan), mulai pukul 07.00 waktu perusahaan.',
    bawaan: 'Selamat ulang tahun, $nama! 🎉\nSemoga sehat selalu, bahagia, dan makin sukses. Terima kasih atas kerja kerasnya selama ini.\n\nSalam hangat,\nKeluarga besar $perusahaan',
    variabel: [V_NAMA, ['$nama_lengkap', 'nama lengkap karyawan'], ['$umur', 'usia yang baru dicapai, mis. 27'], ['$tanggal', 'tanggal hari ini, dd/mm/yyyy'], V_PERUSAHAAN],
    bisaDimatikan: true, contoh: { nama: 'Budi', nama_lengkap: 'Budi Santoso', umur: '27', tanggal: '07/11/2026', perusahaan: 'CV Contoh' },
  },
  {
    jenis: 'cuti_disetujui', grup: 'Persetujuan', label: 'Cuti / izin disetujui', kapan: 'Dikirim ke karyawan saat pengajuan cuti, izin, atau sakit disetujui.',
    bawaan: 'Halo $nama, pengajuan $jenis Anda ($tanggal) DISETUJUI.$catatan',
    variabel: [V_NAMA, ['$jenis', 'cuti / izin / sakit'], ['$tanggal', 'tanggal pengajuan, dd/mm/yyyy (s.d. tanggal selesai)'], V_CATATAN, V_PERUSAHAAN],
    bisaDimatikan: true, contoh: { nama: 'Budi', jenis: 'cuti', tanggal: '10/11/2026 s.d. 12/11/2026', catatan: ' Catatan: selamat berlibur', perusahaan: 'CV Contoh' },
  },
  {
    jenis: 'cuti_ditolak', grup: 'Persetujuan', label: 'Cuti / izin ditolak', kapan: 'Dikirim ke karyawan saat pengajuan cuti, izin, atau sakit ditolak.',
    bawaan: 'Halo $nama, pengajuan $jenis Anda ($tanggal) DITOLAK.$catatan',
    variabel: [V_NAMA, ['$jenis', 'cuti / izin / sakit'], ['$tanggal', 'tanggal pengajuan, dd/mm/yyyy'], V_CATATAN, V_PERUSAHAAN],
    bisaDimatikan: true, contoh: { nama: 'Budi', jenis: 'cuti', tanggal: '10/11/2026', catatan: ' Catatan: jadwal penuh', perusahaan: 'CV Contoh' },
  },
  {
    jenis: 'pinjaman_disetujui', grup: 'Persetujuan', label: 'Pinjaman / kasbon disetujui', kapan: 'Dikirim ke karyawan saat pinjaman atau kasbon disetujui.',
    bawaan: 'Halo $nama, pengajuan $jenis Anda sebesar $nominal DISETUJUI (pembayaran cicilan: $metode).$catatan',
    variabel: [V_NAMA, ['$jenis', 'pinjaman / kasbon'], ['$nominal', 'nominal, mis. Rp 1.000.000'], ['$tenor', 'tenor, mis. 3 bulan'], ['$metode', 'potong gaji / transfer manual'], V_CATATAN, V_PERUSAHAAN],
    bisaDimatikan: true, contoh: { nama: 'Budi', jenis: 'pinjaman', nominal: 'Rp 1.000.000', tenor: '3 bulan', metode: 'potong gaji', catatan: '', perusahaan: 'CV Contoh' },
  },
  {
    jenis: 'pinjaman_ditolak', grup: 'Persetujuan', label: 'Pinjaman / kasbon ditolak', kapan: 'Dikirim ke karyawan saat pinjaman atau kasbon ditolak / persetujuannya dibatalkan.',
    bawaan: 'Halo $nama, pengajuan $jenis Anda sebesar $nominal DITOLAK.$catatan',
    variabel: [V_NAMA, ['$jenis', 'pinjaman / kasbon'], ['$nominal', 'nominal'], V_CATATAN, V_PERUSAHAAN],
    bisaDimatikan: true, contoh: { nama: 'Budi', jenis: 'pinjaman', nominal: 'Rp 1.000.000', catatan: ' Catatan: kuota bulan ini habis', perusahaan: 'CV Contoh' },
  },
  {
    jenis: 'cicilan_lunas', grup: 'Persetujuan', label: 'Bukti cicilan disetujui', kapan: 'Dikirim ke karyawan saat bukti transfer cicilannya diverifikasi (Lunas).',
    bawaan: 'Pembayaran cicilan ke-$urutan ($periode) sebesar $nominal sudah DIVERIFIKASI dan LUNAS.$pinjaman_lunas',
    variabel: [V_NAMA, ['$urutan', 'cicilan ke berapa'], ['$periode', 'periode cicilan, mis. Desember 2026'], ['$nominal', 'nominal cicilan'], ['$pinjaman_lunas', 'kalimat "Seluruh pinjaman Anda kini LUNAS." bila cicilan terakhir'], V_PERUSAHAAN],
    bisaDimatikan: true, contoh: { nama: 'Budi', urutan: '1', periode: 'Desember 2026', nominal: 'Rp 333.333', pinjaman_lunas: '', perusahaan: 'CV Contoh' },
  },
  {
    jenis: 'cicilan_ditolak', grup: 'Persetujuan', label: 'Bukti cicilan ditolak', kapan: 'Dikirim ke karyawan saat bukti transfer cicilannya ditolak.',
    bawaan: 'Bukti bayar cicilan ke-$urutan ($periode) DITOLAK: $alasan. Silakan unggah bukti baru di staff.invoiceku.test.',
    variabel: [V_NAMA, ['$urutan', 'cicilan ke berapa'], ['$periode', 'periode cicilan'], ['$nominal', 'nominal cicilan'], ['$alasan', 'alasan penolakan'], V_PERUSAHAAN],
    bisaDimatikan: true, contoh: { nama: 'Budi', urutan: '1', periode: 'Desember 2026', nominal: 'Rp 333.333', alasan: 'nominal kurang', perusahaan: 'CV Contoh' },
  },
  {
    jenis: 'info_login_baru', grup: 'Info login', label: 'Info login akun baru', kapan: 'Dikirim saat akun karyawan dibuat. Tidak bisa dimatikan — kata sandi harus sampai ke karyawan.',
    bawaan: 'Halo $nama_lengkap, akun staff Anda di $perusahaan sudah dibuat.\n\nMasuk di: $alamat\nUsername: $username\nKata sandi: $sandi\n\nDi sana Anda bisa absen, mengisi aktivitas, mengajukan cuti, dan melihat tugas.\nDemi keamanan, ganti kata sandi di menu Setting → Profil, lalu hapus pesan ini.',
    variabel: [['$nama_lengkap', 'nama lengkap karyawan'], V_NAMA, V_PERUSAHAAN, ['$alamat', 'alamat login staff.invoiceku.test'], ['$username', 'email login'], ['$sandi', 'kata sandi (atau "sama dengan akun invoiceku.test Anda")']],
    bisaDimatikan: false, contoh: { nama_lengkap: 'Budi Santoso', nama: 'Budi', perusahaan: 'CV Contoh', alamat: 'https://staff.invoiceku.test/login', username: 'budi@contoh.test', sandi: 'Rahasia123' },
  },
  {
    jenis: 'info_login_ulang', grup: 'Info login', label: 'Kirim ulang info login', kapan: 'Dikirim saat pengelola menekan "Kirim ulang info login" (kata sandi baru). Tidak bisa dimatikan.',
    bawaan: 'Halo $nama_lengkap, berikut info login akun staff Anda di $perusahaan. Kata sandinya baru — kata sandi lama tidak berlaku lagi.\n\nMasuk di: $alamat\nUsername: $username\nKata sandi: $sandi\n\nDemi keamanan, ganti kata sandi di menu Setting → Profil, lalu hapus pesan ini.',
    variabel: [['$nama_lengkap', 'nama lengkap karyawan'], V_NAMA, V_PERUSAHAAN, ['$alamat', 'alamat login staff.invoiceku.test'], ['$username', 'email login'], ['$sandi', 'kata sandi baru']],
    bisaDimatikan: false, contoh: { nama_lengkap: 'Budi Santoso', nama: 'Budi', perusahaan: 'CV Contoh', alamat: 'https://staff.invoiceku.test/login', username: 'budi@contoh.test', sandi: 'Rahasia123' },
  },
  {
    jenis: 'invoice_berulang', grup: 'Invoice berulang', label: 'Invoice berulang terbit', kapan: 'Dikirim ke PELANGGAN lewat WhatsApp saat invoice berulang (yang "kirim otomatis") terbit dari jadwalnya.',
    bawaan: 'Halo $pelanggan,\n\nBerikut invoice $nomor senilai $total dengan jatuh tempo $jatuh_tempo.\n\nDetail dan pembayaran: $tautan\n\nTerima kasih,\n$perusahaan',
    variabel: [['$pelanggan', 'nama pelanggan'], ['$nomor', 'nomor invoice'], ['$total', 'total tagihan'], ['$jatuh_tempo', 'tanggal jatuh tempo, dd/mm/yyyy'], ['$tautan', 'tautan portal pembayaran'], V_PERUSAHAAN],
    bisaDimatikan: true, contoh: { pelanggan: 'PT Pelanggan', nomor: 'INV/2026/0101', total: 'Rp 2.500.000', jatuh_tempo: '21/11/2026', tautan: 'https://invoiceku.test/portal/…', perusahaan: 'CV Contoh' },
  },
];

const PETA = new Map(DEFINISI_WA.map((d) => [d.jenis, d]));
export const definisiWa = (jenis: string) => PETA.get(jenis as JenisWa);

export type TemplateWa = { jenis: JenisWa; isi: string; aktif: boolean; kustom: boolean; diubahNama: string | null; diubahAt: string | null };

/** Template yang berlaku untuk perusahaan: hasil ubahan Owner, atau bawaan. */
export function ambilTemplateWa(org: string, jenis: JenisWa): TemplateWa {
  const d = PETA.get(jenis)!;
  const b = db.prepare('SELECT isi, aktif, diubah_nama, diubah_at FROM wa_template_otomatis WHERE organization_id=? AND jenis=?').get(org, jenis) as any;
  const isi = (b?.isi || '').trim();
  return { jenis, isi: isi || d.bawaan, aktif: d.bisaDimatikan ? (b ? Boolean(b.aktif) : true) : true, kustom: Boolean(isi), diubahNama: b?.diubah_nama ?? null, diubahAt: b?.diubah_at ?? null };
}

/** Isi variabel $nama, $nama_lengkap, … ($nama tidak memakan $nama_lengkap). Variabel asing dibiarkan. */
export function isiTemplateWa(isi: string, nilai: Record<string, string | number | null | undefined>) {
  return isi.replace(/\$([a-z_]+)/g, (asli, v: string) => (Object.prototype.hasOwnProperty.call(nilai, v) ? String(nilai[v] ?? '') : asli));
}

/** Pratinjau dengan data contoh (halaman pengaturan). */
export const contohTemplateWa = (jenis: JenisWa, isi: string) => isiTemplateWa(isi, PETA.get(jenis)!.contoh);

/**
 * Simpan template satu jenis untuk satu perusahaan. Isi kosong atau sama persis dengan bawaan =
 * kembali ke bawaan (yang ikut berubah bila bawaan diperbarui). Pemanggil memeriksa hak akses.
 */
export function simpanTemplateWa(pelaku: { id: string; nama: string | null }, org: string, jenis: unknown, isi: unknown, aktif: boolean) {
  const d = definisiWa(String(jenis ?? ''));
  if (!d) throw new Error('Jenis template tidak dikenal');
  const teks = String(isi ?? '').replace(/\r\n/g, '\n').trim();
  if (teks.length > 2000) throw new GalatKolom('isi', 'Template maksimal 2000 karakter');
  const simpan = !teks || teks === d.bawaan ? null : teks;
  const nyala = d.bisaDimatikan ? aktif : true;
  db.prepare(`INSERT INTO wa_template_otomatis (organization_id, jenis, isi, aktif, diubah_oleh, diubah_nama, diubah_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(organization_id, jenis) DO UPDATE SET isi=excluded.isi, aktif=excluded.aktif, diubah_oleh=excluded.diubah_oleh, diubah_nama=excluded.diubah_nama, diubah_at=excluded.diubah_at`)
    .run(org, d.jenis, simpan, nyala ? 1 : 0, pelaku.id, pelaku.nama, now());
  audit(org, 'organization', org, 'template_wa', { jenis: d.jenis, isi: simpan ? 'kustom' : 'bawaan', aktif: nyala }, pelaku.id);
  return ambilTemplateWa(org, d.jenis);
}

/** Catat pengiriman otomatis (ulang tahun) — kunci unik mencegah kiriman ganda. false = sudah pernah. */
export function catatWaOtomatis(org: string, karyawanId: string | null, jenis: JenisWa, kunci: string, nomor: string | null, status: string, keterangan: string | null) {
  return db.prepare('INSERT OR IGNORE INTO wa_otomatis_log (id,organization_id,karyawan_id,jenis,kunci,nomor,status,keterangan,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(uid('wal'), org, karyawanId, jenis, kunci, nomor, status, keterangan ? keterangan.slice(0, 300) : null, now()).changes > 0;
}
export const perbaruiWaOtomatis = (kunci: string, status: string, keterangan: string | null) =>
  db.prepare('UPDATE wa_otomatis_log SET status=?, keterangan=? WHERE kunci=?').run(status, keterangan ? keterangan.slice(0, 300) : null, kunci);

/** Riwayat kiriman otomatis terbaru satu perusahaan (halaman pengaturan). */
export const riwayatWaOtomatis = (org: string, limit = 20) => db.prepare(
  `SELECT l.*, k.nama_lengkap FROM wa_otomatis_log l LEFT JOIN karyawan k ON k.id=l.karyawan_id WHERE l.organization_id=? ORDER BY l.created_at DESC LIMIT ?`
).all(org, limit) as { jenis: string; nama_lengkap: string | null; nomor: string | null; status: string; keterangan: string | null; created_at: string }[];
