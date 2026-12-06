/**
 * Siapa boleh berbuat apa — satu-satunya sumber kebenaran untuk hak akses.
 *
 * InvoiceKU memakai tiga peran:
 *
 *                                Master Admin   Admin   Pelanggan
 *   lihat pelanggan & invoice         ✓           ✓        –
 *   operasional                       ✓           ✓        –     invoice, pelanggan, pembayaran, pengingat
 *   verifikasi pembayaran             ✓           ✓        –
 *   laporan                           ✓           ✓        –
 *   pengaturan operasional            ✓                    –     rekening, penomoran, penanda tangan
 *   kop perusahaan & integrasi WA     ✓                    –     logo, nama, alamat, NIB, NPWP, PKP, token WA
 *   kelola pengguna                   ✓                    –
 *   hapus permanen invoice/pelanggan  ✓           ✓        –
 *   portal tagihan sendiri            –           –        ✓     lewat tautan bertoken dari WhatsApp, tanpa akun
 *
 * Master Admin dan Admin adalah akun yang login (tabel users + user_organizations). Pelanggan
 * TIDAK punya akun: ia membuka /portal/<token> dari tautan yang dikirim lewat WhatsApp/email.
 * Setiap pemeriksaan dijalankan di server; menyembunyikan tombol hanya kenyamanan.
 */

export const PERAN = ['master', 'admin'] as const;
export type Peran = (typeof PERAN)[number];

export const LABEL_PERAN: Record<string, string> = {
  master: 'Master Admin',
  admin: 'Admin',
};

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
  | 'pembayaran.verifikasi';

const MATRIKS: Record<Izin, readonly Peran[]> = {
  operasional: ['master', 'admin'],
  laporan: ['master', 'admin'],
  'pengaturan.operasional': ['master'],
  'kop.ubah': ['master'],
  'pengguna.kelola': ['master'],
  'invoice.hapusPermanen': ['master', 'admin'],
  'pelanggan.hapus': ['master', 'admin'],
  'integrasi.kelola': ['master'],
  'pembayaran.verifikasi': ['master', 'admin'],
};

export type PemegangAkses = { role?: string | null; is_master_utama?: number | boolean | null };

/** Akun Master Admin pertama (dibuat lewat /setup atau data demo). */
export const masterUtama = (user: PemegangAkses | null | undefined) => Boolean(user?.is_master_utama);

export function boleh(user: PemegangAkses | null | undefined, izin: Izin): boolean {
  if (!user) return false;
  return MATRIKS[izin].includes(user.role as Peran);
}

export class AksesDitolak extends Error {}

/** Menghentikan aksi bila izinnya tidak dimiliki. Pesannya tampil sebagai flash. */
export function wajib(user: PemegangAkses | null | undefined, izin: Izin): void {
  if (!boleh(user, izin)) throw new AksesDitolak('Anda tidak punya hak untuk tindakan ini');
}

/** Peran yang boleh diberikan/dikelola pengguna ini: Master Admin mengelola semua peran. */
export function peranYangBisaDikelola(user: PemegangAkses | null | undefined): Peran[] {
  if (!user) return [];
  return user.role === 'master' ? ['master', 'admin'] : [];
}

/** Mengubah PERAN pengguna yang sudah ada hanya oleh Master Admin. */
export const bolehUbahPeran = (user: PemegangAkses | null | undefined) => Boolean(user && user.role === 'master');
