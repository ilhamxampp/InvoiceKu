import { formatTanggal, formatTanggalJam } from './waktu';
export const money = (value: number) => new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(value || 0);
/**
 * Rupiah yang jujur terhadap pecahan: desimal ditampilkan hanya bila ada.
 *
 * money() membulatkan ke rupiah utuh, dan itu benar untuk jumlah yang ditagih. Tetapi untuk
 * HARGA SATUAN pembulatan itu menipu: 673.500,33 × 3 tercetak sebagai "Rp 673.500 × 3"
 * sementara jumlahnya Rp 2.020.501 — pelanggan yang mengalikan sendiri menemukan selisih
 * satu rupiah pada dokumen resmi dan wajar mempertanyakannya.
 */
export const moneyPrecise = (value: number) => {
  const n = Number(value) || 0;
  const pecahan = Math.abs(n % 1) > 0.0000001;
  return new Intl.NumberFormat('id-ID', {
    style: 'currency', currency: 'IDR',
    minimumFractionDigits: pecahan ? 2 : 0,
    maximumFractionDigits: pecahan ? 2 : 0,
  }).format(n);
};

export const number = (value: number) => new Intl.NumberFormat('id-ID').format(value || 0);
/** Semua tanggal tampil dd/mm/yyyy (lib/waktu.ts). Nama lama dipertahankan untuk pemanggil yang sudah ada. */
export const dateId = (value: string | null | undefined, zona?: string | null) => (value ? formatTanggal(value, zona) : '—');
export const dateTimeId = (value: string | null | undefined, zona?: string | null) => (value ? formatTanggalJam(value, zona) : '—');
export const monthId = (period: string) => new Intl.DateTimeFormat('id-ID', { month: 'short', year: 'numeric' }).format(new Date(`${period}-01T00:00:00`));

export const statusText = (status: string) =>
  ({ draft: 'Draft', sent: 'Terkirim', partial: 'Sebagian', paid: 'Lunas', overdue: 'Terlambat', cancelled: 'Dibatalkan', converted: 'Dikonversi', accepted: 'Disetujui', expired: 'Kedaluwarsa' }[status] || status);

/**
 * Status invoice seperti yang dilihat pengguna: hanya tiga.
 *
 *   Lunas        sisa tagihan sudah 0
 *   Belum        draft, terkirim, dibayar sebagian, maupun terlambat
 *   Batal        dibatalkan
 *
 * Status rinci di database (draft/sent/partial/overdue/...) TETAP ada dan dipakai di
 * belakang layar: draft menentukan invoice belum dikirim, overdue memicu pengingat
 * otomatis. Yang diringkas hanya tampilannya.
 */
export type StatusInvoice = 'lunas' | 'belum' | 'batal';
export const STATUS_INVOICE: { kode: StatusInvoice; label: string; kelas: string }[] = [
  { kode: 'lunas', label: 'Lunas', kelas: 'paid' },
  { kode: 'belum', label: 'Belum', kelas: 'partial' },
  { kode: 'batal', label: 'Batal', kelas: 'cancelled' },
];
export const kodeStatusInvoice = (i: { status?: string; balance?: number | string }): StatusInvoice =>
  i?.status === 'cancelled' ? 'batal' : Number(i?.balance) <= 0 ? 'lunas' : 'belum';
export const statusInvoice = (i: { status?: string; balance?: number | string }) =>
  STATUS_INVOICE.find((s) => s.kode === kodeStatusInvoice(i))!;

/** Kelas badge untuk status dokumen maupun status job notifikasi. */
export const badgeClass = (status: string) =>
  ({ paid: 'paid', sent: 'sent', partial: 'partial', overdue: 'overdue', draft: 'draft', cancelled: 'cancelled', converted: 'paid', queued: 'sent', mock: 'draft', skipped: 'draft', failed: 'overdue' }[status] || 'draft');

export const jobStatusText = (status: string) =>
  ({ queued: 'Antre', sent: 'Terkirim', mock: 'Simulasi', skipped: 'Dilewati', failed: 'Gagal', cancelled: 'Dibatalkan' }[status] || status);

export const auditText = (action: string) =>
  ({ created: 'dibuat', sent: 'dikirim', recorded: 'dicatat', converted: 'dikonversi', cancelled: 'dibatalkan', queued: 'diantrekan', run: 'dijalankan', generated: 'menghasilkan invoice', paused: 'dijeda', activated: 'diaktifkan', deleted: 'dihapus', updated: 'diubah', archived: 'diarsipkan', restored: 'dipulihkan', webhook: 'lewat webhook' }[action] || action);

export const initials = (name: string) => (name || '?').split(' ').map((part) => part[0]).join('').slice(0, 2).toUpperCase();

/* ---------- dokumen cetak ---------- */

export const jenisPenerimaText = (type: string) => (type === 'person' ? 'Perorangan' : 'Perusahaan');

/**
 * Baris alamat tujuan pada surat: sapaan dulu, baru nama penerima.
 *
 * Badan usaha tidak disapa langsung dengan "Bapak/Ibu" melainkan lewat jabatan, karena
 * yang membuka surat belum tentu orang yang sama dari waktu ke waktu.
 */
export const tujuanSurat = (type: string, name: string) =>
  type === 'person' ? ['Bapak/Ibu', name] : ['Bapak/Ibu Pimpinan', name];

const SATUAN = ['', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan', 'sepuluh', 'sebelas'];

function ejaAngka(n: number): string {
  if (n < 12) return SATUAN[n]!;
  if (n < 20) return `${ejaAngka(n - 10)} belas`;
  if (n < 100) return `${ejaAngka(Math.floor(n / 10))} puluh${n % 10 ? ` ${ejaAngka(n % 10)}` : ''}`;
  if (n < 200) return `seratus${n % 100 ? ` ${ejaAngka(n % 100)}` : ''}`;
  if (n < 1000) return `${ejaAngka(Math.floor(n / 100))} ratus${n % 100 ? ` ${ejaAngka(n % 100)}` : ''}`;
  if (n < 2000) return `seribu${n % 1000 ? ` ${ejaAngka(n % 1000)}` : ''}`;
  if (n < 1e6) return `${ejaAngka(Math.floor(n / 1000))} ribu${n % 1000 ? ` ${ejaAngka(n % 1000)}` : ''}`;
  if (n < 1e9) return `${ejaAngka(Math.floor(n / 1e6))} juta${n % 1e6 ? ` ${ejaAngka(n % 1e6)}` : ''}`;
  if (n < 1e12) return `${ejaAngka(Math.floor(n / 1e9))} miliar${n % 1e9 ? ` ${ejaAngka(n % 1e9)}` : ''}`;
  return `${ejaAngka(Math.floor(n / 1e12))} triliun${n % 1e12 ? ` ${ejaAngka(n % 1e12)}` : ''}`;
}

/**
 * Nominal dalam huruf untuk kwitansi ("Satu juta lima ratus ribu rupiah").
 *
 * Kwitansi Indonesia menuliskan jumlah dua kali — angka dan huruf — supaya angka yang
 * sudah ditandatangani tidak bisa ditambahi digit di kemudian hari. Pecahan sen
 * diabaikan karena seluruh nominal di aplikasi ini disimpan sebagai rupiah bulat.
 */
export const terbilangKalimat = (value: number) => {
  const n = Math.floor(Math.abs(value || 0));
  if (n === 0) return 'Nol rupiah';
  const kata = ejaAngka(n).replace(/\s+/g, ' ').trim();
  return `${kata.charAt(0).toUpperCase()}${kata.slice(1)} rupiah`;
};

/**
 * Menebak nama kota dari alamat bisnis, untuk baris "Kota, tanggal" pada surat.
 *
 * Surat resmi Indonesia membuka dengan tempat dan tanggal penerbitan. Daripada menambah
 * satu kolom lagi yang harus diisi manual, kota diambil dari alamat yang memang sudah
 * ada: potongan terakhir yang masih mengandung huruf, dengan kode pos dibuang.
 *
 *   "Citrasun Garden, Semarang"            -> "Semarang"
 *   "Jl. Contoh No. 1, Semarang 00000"    -> "Semarang"
 *   "Jakarta, Indonesia"                   -> "Jakarta"
 *
 * Nama negara pada potongan terakhir dilewati. Alamat yang ditutup "Indonesia" akan
 * mencetak "Indonesia, 25 September 2026" di kepala surat — keliru, tapi tidak cukup
 * kentara untuk tertangkap sebelum suratnya terlanjur beredar.
 *
 * Alamat yang tidak berpola seperti itu akan menghasilkan tebakan yang meleset, jadi
 * pemanggilnya harus siap menampilkan tanggal saja bila hasilnya kosong.
 */
const BUKAN_KOTA = ['indonesia', 'republik indonesia', 'id', 'idn'];

/** Potongan yang menyebut provinsi, bukan kota atau kabupaten tempat surat dibuat. */
const PROVINSI = ['daerah istimewa', 'provinsi', 'prov.', 'dki ', 'd.i. ', 'di '];

/** Awalan wilayah administratif yang tidak ikut ditulis pada kepala surat. */
const AWALAN_WILAYAH = ['kabupaten ', 'kab. ', 'kab ', 'kotamadya ', 'kota ', 'kecamatan ', 'kec. ', 'kec '];

export const kotaDari = (address?: string | null) => {
  const potongan = String(address || '')
    .split(/[,\n]/)
    .map((bagian) => bagian.replace(/\d+/g, '').trim())
    .filter((bagian) => {
      const kecil = bagian.toLowerCase();
      if (bagian.length < 3 || bagian.length > 30) return false;
      if (BUKAN_KOTA.includes(kecil)) return false;
      return !PROVINSI.some((awalan) => kecil.startsWith(awalan));
    });
  const pilihan = potongan.length ? potongan[potongan.length - 1]! : '';
  const kecil = pilihan.toLowerCase();
  const awalan = AWALAN_WILAYAH.find((a) => kecil.startsWith(a));
  return awalan ? pilihan.slice(awalan.length).trim() : pilihan;
};

/** Tanggal dokumen cetak — sama dengan dateId (dd/mm/yyyy), dipertahankan untuk pemanggil lama. */
export const dateLong = (value: string | null | undefined, zona?: string | null) => (value ? formatTanggal(value, zona) : '—');

export const metodeText = (method: string) =>
  ({ transfer: 'Transfer Bank', cash: 'Tunai', card: 'Kartu', gateway_mock: 'Transfer Bank', gateway: 'Transfer Bank' }[method] || method);

/**
 * Kota untuk kepala surat: yang diisi pengguna, atau tebakan dari alamat bila kosong.
 *
 * Semua dokumen memanggil ini, bukan kotaDari() langsung — supaya tidak ada halaman
 * yang tertinggal memakai tebakan setelah pengguna menuliskan kotanya sendiri.
 */
export const kotaSurat = (org: { letter_city?: string | null; address?: string | null } | null | undefined) =>
  org?.letter_city?.trim() || kotaDari(org?.address);
