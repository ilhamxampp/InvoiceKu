import './env';
import { privySiap } from './meterai';

/**
 * Tanda tangan digital (Privy): titik sambung, belum ada panggilan API.
 *
 * Pasangan dari src/lib/meterai.ts. Akun dan kredensial Privy belum tersedia, jadi berkas
 * ini hanya menetapkan bentuk pemanggilnya — saat kunci sandbox datang, yang perlu diisi
 * cukup badan `tandaTanganiDokumen`.
 *
 * ────────────────────────────────────────────────────────────────────────────────────
 * YANG PERLU DIKETAHUI SEBELUM MENYAMBUNGKAN PRIVY
 *
 * 1. Tanda tangan digital tersertifikasi hanya sah bila dibubuhkan oleh penyelenggara
 *    sertifikasi elektronik (PSrE) — Privy salah satunya. Menempelkan GAMBAR tanda tangan
 *    ke PDF bukan tanda tangan digital. Ruang tanda tangan di dokumen tetap ruang kosong.
 *
 * 2. Penanda tangan harus punya akun Privy terverifikasi (e-KYC) atas namanya sendiri.
 *    Akun perusahaan saja tidak cukup: sertifikat melekat pada orang, bukan pada aplikasi.
 *
 * 3. Urutan bila dokumen butuh keduanya: TANDA TANGAN DULU, LALU METERAI. Meterai yang
 *    dibubuhkan lebih dulu akan rusak keabsahannya oleh perubahan PDF sesudahnya.
 *
 * 4. Sama seperti meterai: PDF hasil Privy itulah dokumen yang sah. Simpan, dan jangan
 *    buat ulang PDF dari HTML untuk dokumen yang sudah ditandatangani.
 * ────────────────────────────────────────────────────────────────────────────────────
 */

export type StatusTandaTangan = {
  /** Kredensial Privy sudah diisi. */
  siap: boolean;
  penyedia: 'privy' | 'belum-diatur';
};

export function statusTandaTangan(): StatusTandaTangan {
  const siap = privySiap();
  return { siap, penyedia: siap ? 'privy' : 'belum-diatur' };
}

export type HasilTandaTangan =
  | { ok: true; pdf: Uint8Array; idDokumenPrivy: string }
  | { ok: false; alasan: string };

/**
 * Menandatangani PDF secara digital atas nama penanda tangan dokumen.
 *
 * ►►► TITIK INTEGRASI PRIVY ◄◄◄
 *
 * Bentuk yang diharapkan (pastikan terhadap dokumentasi API dari Privy):
 *
 *   1. Unggah PDF beserta koordinat ruang tanda tangan (`[data-slot-ttd]` pada komponen
 *      TandaTangan) dan identitas Privy penanda tangan.
 *   2. Privy meminta persetujuan penanda tangan (OTP/aplikasi) — prosesnya asinkron,
 *      hasilnya datang lewat webhook atau dengan menanyakan status dokumen.
 *   3. Simpan PDF bertanda tangan, lalu bila perlu lanjutkan ke `bubuhkanMeterai`.
 */
export async function tandaTanganiDokumen(
  _pdf: Uint8Array,
  _dokumen: { nomor: string; penandaTangan: string },
): Promise<HasilTandaTangan> {
  if (!statusTandaTangan().siap) {
    return { ok: false, alasan: 'Integrasi Privy belum diatur: PRIVY_API_KEY dan PRIVY_MERCHANT_KEY masih kosong' };
  }

  // ►►► Panggilan ke API Privy dipasang di sini. ◄◄◄
  return { ok: false, alasan: 'Tanda tangan digital otomatis belum diimplementasikan' };
}
