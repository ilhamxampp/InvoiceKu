import './env';

/**
 * E-meterai: penentuan kapan slot meterai muncul, dan titik sambung ke penyedianya.
 *
 * Dokumen bernilai besar perlu dibubuhi meterai. Yang dikerjakan berkas ini baru SATU hal:
 * memutuskan apakah sebuah dokumen membutuhkan slot meterai dan menyediakan tempat yang
 * jelas untuk menyambungkannya ke penyedia nanti. TIDAK ADA panggilan ke API mana pun di
 * sini — kunci API Privy belum tersedia.
 *
 * ────────────────────────────────────────────────────────────────────────────────────
 * YANG PERLU DIKETAHUI SEBELUM MENYAMBUNGKAN PRIVY
 *
 * 1. E-meterai hanya sah bila dibubuhkan lewat sistem resmi (Peruri atau distributornya,
 *    termasuk Privy). Menempelkan GAMBAR meterai ke PDF bukan meterai, dan memalsukan
 *    meterai adalah tindak pidana. Slot yang disediakan di dokumen ini adalah ruang
 *    KOSONG tempat meterai resmi nanti dibubuhkan — bukan gambar meterai.
 *
 * 2. Setelah dibubuhi, PDF hasil pembubuhan itulah dokumen yang sah. Aplikasi harus
 *    menyimpannya dan berhenti membuat ulang PDF dari HTML untuk dokumen tersebut,
 *    karena hasil pembuatan ulang tidak membawa meterainya.
 *
 * 3. Setiap pembubuhan memakai kuota berbayar. Penyambungan nanti wajib menjaga agar satu
 *    dokumen tidak terbubuhi dua kali ketika permintaan diulang.
 *
 * 4. Ambang di bawah adalah kebijakan bisnis, BUKAN ambang menurut peraturan. UU Bea
 *    Meterai menyebut dokumen yang menyatakan penerimaan uang di atas Rp 5.000.000;
 *    pastikan angka yang dipakai sudah dikonfirmasi ke konsultan pajak.
 * ────────────────────────────────────────────────────────────────────────────────────
 */

/** Nilai dokumen minimum yang memunculkan slot meterai. Bisa diatur lewat .env. */
export const ambangMeterai = () => {
  const n = Number(process.env.METERAI_MIN_TOTAL || 10_000_000);
  return Number.isFinite(n) && n > 0 ? n : 10_000_000;
};

/** Perlukah dokumen dengan nilai ini dibubuhi meterai? */
export const perluMeterai = (total: number) => Number(total || 0) >= ambangMeterai();

export type StatusMeterai = {
  /** Slot meterai ditampilkan pada dokumen. */
  perlu: boolean;
  /** Penyedia sudah dikonfigurasi dan siap dipanggil. */
  siap: boolean;
  penyedia: 'privy' | 'belum-diatur';
};

/**
 * Keadaan e-meterai untuk sebuah dokumen.
 *
 * `siap` masih selalu false sampai kredensial Privy diisi; slot meterai tetap muncul agar
 * dokumen bisa dicetak lalu dibubuhi meterai lewat jalur resmi secara manual untuk
 * sementara waktu.
 */
/** Kredensial Privy terisi. Dipakai bersama oleh e-meterai dan tanda tangan digital. */
export const privySiap = () => Boolean(process.env.PRIVY_API_KEY && process.env.PRIVY_MERCHANT_KEY);

export function statusMeterai(total: number): StatusMeterai {
  const siap = privySiap();
  return { perlu: perluMeterai(total), siap, penyedia: siap ? 'privy' : 'belum-diatur' };
}

export type HasilBubuh =
  | { ok: true; pdf: Uint8Array; nomorSeri: string }
  | { ok: false; alasan: string };

/**
 * Membubuhkan e-meterai pada sebuah PDF.
 *
 * ►►► TITIK INTEGRASI PRIVY ◄◄◄
 *
 * Di sinilah panggilan ke API Privy dipasang nanti. Bentuk yang diharapkan kira-kira:
 *
 *   1. Unggah PDF ke endpoint pembubuhan milik Privy beserta koordinat slot meterai
 *      (lihat `.slot-meterai` pada komponen TandaTangan untuk posisinya di dokumen).
 *   2. Terima PDF hasil pembubuhan beserta nomor seri meterainya.
 *   3. Simpan PDF itu sebagai dokumen yang sah, catat nomor serinya, dan kunci dokumen
 *      dari pembuatan ulang.
 *
 * Yang masih harus disiapkan sebelum itu: akun Privy, kuota meterai, serta
 * PRIVY_API_KEY dan PRIVY_MERCHANT_KEY di .env.
 *
 * Selama belum tersambung fungsi ini menolak dengan alasan yang terbaca, bukan melempar
 * galat — pemanggilnya sudah bisa ditulis sekarang tanpa menunggu kredensial.
 */
export async function bubuhkanMeterai(_pdf: Uint8Array, _dokumen: { nomor: string; total: number }): Promise<HasilBubuh> {
  const status = statusMeterai(_dokumen.total);
  if (!status.perlu) return { ok: false, alasan: `Dokumen di bawah ambang meterai (${ambangMeterai()})` };
  if (!status.siap) return { ok: false, alasan: 'Integrasi Privy belum diatur: PRIVY_API_KEY dan PRIVY_MERCHANT_KEY masih kosong' };

  // ►►► Panggilan ke API Privy dipasang di sini. ◄◄◄
  return { ok: false, alasan: 'Pembubuhan otomatis belum diimplementasikan' };
}
