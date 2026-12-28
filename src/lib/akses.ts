/**
 * Siapa boleh berbuat apa — satu-satunya sumber kebenaran untuk hak akses.
 *
 * Role melekat pada KEANGGOTAAN (user_organizations), bukan pada akun: role berlaku di
 * perusahaan yang sedang aktif pada sesi. Setiap pemeriksaan di sini dijalankan di server;
 * menyembunyikan tombol di tampilan hanyalah kenyamanan, bukan pengamanan.
 *
 *                         super admin*  pemilik  admin   staf  NOC/teknisi
 *   lihat pelanggan & invoice   ✓          ✓       ✓            ✓    hanya melihat (lihat jagaLihatSaja)
 *   operasional                 ✓          ✓       ✓                 invoice, pelanggan, pembayaran, ...
 *   verifikasi pembayaran       ✓          ✓       ✓                 pembayaran manual lahir "menunggu"
 *   laporan                     ✓          ✓       ✓
 *   pengaturan operasional      ✓          ✓                         rekening, penomoran, penanda tangan
 *   kop perusahaan              ✓          ✓                         logo, nama, alamat, NIB, NPWP, PKP
 *   kelola pengguna             ✓          ✓                         ubah PERAN hanya pemilik (bolehUbahPeran)
 *   hapus permanen invoice      ✓                  ✓
 *   hapus pelanggan             ✓                  ✓                 termasuk hapus lunak ke Arsip
 *   karyawan & absensi          ✓          ✓                         gaji & tunjangan: pemilik hanya MELIHAT
 *   status bayar gaji           ✓          ✓       ✓                 admin melihat status saja, tanpa nominal
 *   kuota cuti perusahaan       ✓          ✓                         peran lain hanya melihat
 *   bonus aktivitas harian      ✓                                    peran lain tidak melihat (403)
 *
 * (*) "Super admin perusahaan" = role 'master' (dulu "Admin master"; nilai di database tetap).
 * NOC & teknisi hanya melihat pelanggan dan invoice beserta status bayarnya; seluruh
 * perubahan ditolak middleware (jagaLihatSaja), menu lain disembunyikan.
 * Staf tidak memakai invoiceku.test sama sekali: dialihkan ke portal karyawan staff.invoiceku.test (jagaStaf).
 * Integrasi WA & Moota hanya super admin utama di /admin/integrasi.
 *
 * Master utama (users.is_master_utama) berada di atas semua perusahaan: bertindak sebagai
 * admin master di perusahaan mana pun yang ia buka, dan satu-satunya yang boleh membuat
 * perusahaan baru serta master utama lain.
 */

export const PERAN = ['master', 'owner', 'admin', 'staf', 'noc', 'teknisi'] as const;
export type Peran = (typeof PERAN)[number];

export const LABEL_PERAN: Record<string, string> = {
  master: 'Super admin perusahaan',
  owner: 'Pemilik',
  admin: 'Admin',
  staf: 'Staf',
  noc: 'NOC',
  teknisi: 'Teknisi',
};

/** Role yang hanya boleh MELIHAT pelanggan & invoice di invoiceku.test. */
export const PERAN_LIHAT_SAJA: readonly string[] = ['noc', 'teknisi'];
export const lihatSaja = (user: PemegangAkses | null | undefined) =>
  Boolean(user && !masterUtama(user) && PERAN_LIHAT_SAJA.includes(String(user.role)));

export const peranValid = (nilai: unknown): nilai is Peran => PERAN.includes(nilai as Peran);

export type Izin =
  | 'operasional'
  | 'laporan'
  | 'pengaturan.operasional'
  | 'kop.ubah'
  | 'pengguna.kelola'
  | 'invoice.hapusPermanen'
  | 'pelanggan.hapus'
  | 'integrasi.kelola'
  | 'karyawan.kelola'
  | 'gaji.status'
  | 'cuti.kuota'
  | 'bonus.aktivitas'
  | 'bonus.absen'
  | 'perusahaan.buat'
  | 'masterUtama.kelola'
  | 'pembayaran.verifikasi';

const MATRIKS: Record<Izin, readonly Peran[]> = {
  operasional: ['master', 'owner', 'admin'],
  laporan: ['master', 'owner', 'admin'],
  'pengaturan.operasional': ['master', 'owner'],
  'kop.ubah': ['master', 'owner'],
  'pengguna.kelola': ['master', 'owner'],
  'invoice.hapusPermanen': ['master', 'admin'],
  'pelanggan.hapus': ['master', 'admin'],
  // Integrasi WhatsApp & Moota diatur HANYA oleh super admin utama di /admin/integrasi (2026-10-29).
  'integrasi.kelola': [],
  'karyawan.kelola': ['master', 'owner'],
  // Ubah status bayar gaji (Belum ⇄ Sudah dibayar) di halaman gaji perusahaan. Admin hanya melihat
  // status, tidak nominal (nominal tetap karyawan.kelola).
  'gaji.status': ['master', 'owner', 'admin'],
  // Kuota cuti perusahaan (Pengaturan perusahaan): peran lain hanya melihat; endpoint menjawab 403.
  'cuti.kuota': ['master', 'owner'],
  // Bonus aktivitas harian: HANYA Super admin perusahaan — Pemilik pun tidak melihat bagiannya.
  'bonus.aktivitas': ['master'],
  // Nominal bonus per absen (v51, dibayar bersama gaji): Super admin perusahaan & Pemilik; lainnya 403.
  'bonus.absen': ['master', 'owner'],
  'perusahaan.buat': [],
  'masterUtama.kelola': [],
  // Verifikasi pembayaran (salinan InvoiceKU): sisa tagihan baru berkurang setelah diverifikasi.
  'pembayaran.verifikasi': ['master', 'owner', 'admin'],
};

export type PemegangAkses = { role?: string | null; is_master_utama?: number | boolean | null };

export const masterUtama = (user: PemegangAkses | null | undefined) => Boolean(user?.is_master_utama);

export function boleh(user: PemegangAkses | null | undefined, izin: Izin): boolean {
  if (!user) return false;
  if (masterUtama(user)) return true;
  return MATRIKS[izin].includes(user.role as Peran);
}

export class AksesDitolak extends Error {}

/** Menghentikan aksi bila izinnya tidak dimiliki. Pesannya tampil sebagai flash. */
export function wajib(user: PemegangAkses | null | undefined, izin: Izin): void {
  if (!boleh(user, izin)) throw new AksesDitolak('Anda tidak punya hak untuk tindakan ini');
}

/**
 * Role apa saja yang boleh diberikan atau dikelola oleh pengguna ini.
 *
 * Super admin (master) mengelola semua role di perusahaannya; pemilik hanya admin, NOC, teknisi. Batas ini
 * berlaku dua arah: pemilik tidak boleh menaikkan admin menjadi pemilik, dan juga tidak
 * boleh menyentuh akun pemilik atau admin master yang sudah ada.
 */
export function peranYangBisaDikelola(user: PemegangAkses | null | undefined): Peran[] {
  if (!user) return [];
  if (masterUtama(user) || user.role === 'master' || user.role === 'owner') return ['master', 'owner', 'admin', 'staf', 'noc', 'teknisi'];
  return [];
}

/**
 * Mengubah PERAN pengguna yang sudah ada hanya boleh oleh Pemilik perusahaan (dan master utama /
 * super admin platform lewat dashboard admin). Super admin perusahaan tetap boleh mengelola
 * pengguna (tambah, ubah data, hapus), tetapi tidak menaikkan/menurunkan peran.
 */
export const bolehUbahPeran = (user: PemegangAkses | null | undefined) => Boolean(user && (masterUtama(user) || user.role === 'owner'));

/** Peran yang bisa dipilih di form "Ubah peran" (dashboard admin & invoiceku.test). */
export const PERAN_PILIHAN: readonly Peran[] = ['owner', 'master', 'admin', 'staf'];
