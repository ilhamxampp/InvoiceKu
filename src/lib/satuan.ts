/**
 * Satuan yang bisa dipilih pada baris tagihan, sesuai urutan tampil di dropdown.
 *
 * Untuk menambah satuan cukup tambahkan di daftar ini — form, validasi, dan dokumen cetak
 * semuanya membaca dari sini. Jangan menghapus satuan yang sudah pernah dipakai: baris
 * lama yang memakainya akan ditolak saat dokumennya disalin (konversi penawaran, invoice
 * berulang).
 */
export const SATUAN = ['pcs', 'hoop', 'lot', 'tahun', 'bulan', 'stage', 'kg', 'unit', 'meter', 'batang', 'rol'] as const;

export type Satuan = (typeof SATUAN)[number];

export const SATUAN_BAWAAN: Satuan = 'pcs';

/** Satuan yang sah, atau satuan bawaan bila kosong/tidak dikenal. */
export const satuanValid = (nilai: unknown): Satuan =>
  SATUAN.includes(String(nilai || '').trim().toLowerCase() as Satuan)
    ? (String(nilai).trim().toLowerCase() as Satuan)
    : SATUAN_BAWAAN;

/**
 * Teks jumlah untuk dokumen, mis. "100 pcs".
 * Baris lama tanpa satuan tetap tercetak angkanya saja, persis seperti saat dikirim.
 */
export const teksJumlah = (jumlah: string, satuan?: string | null) => (satuan ? `${jumlah} ${satuan}` : jumlah);
