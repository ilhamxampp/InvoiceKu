import './env';
import { db } from './sqlite';
import { now } from './db';
import type { PemegangAkses } from './akses';

/**
 * Hapus (lunak) invoice / kwitansi dari daftarnya, pemulihannya, dan pencegahan dokumen kembar.
 *
 *   Siapa      Master Admin dan Admin. Peran lain → 403.
 *   Caranya    setLifecycle (lib/db.ts): deleted_at + deleted_by; kwitansi sekaligus membatalkan
 *              pembayarannya (sisa tagihan invoice kembali). Nomor dokumen dari pencacah
 *              document_counters — nomor yang terhapus TIDAK dipakai ulang dan tidak diurutkan ulang.
 *   Kembar     token sekali pakai per form (form_kirim).
 */

export type JenisDokumen = 'invoice' | 'payment';
export const JENIS_DOKUMEN: Record<JenisDokumen, { label: string; daftar: string }> = {
  invoice: { label: 'Invoice', daftar: '/invoices' },
  payment: { label: 'Kwitansi', daftar: '/payments' },
};
export const jenisDokumenSah = (v: unknown): v is JenisDokumen => v === 'invoice' || v === 'payment';

const PERAN_HAPUS = ['master', 'admin'];
export const bolehHapusDokumen = (user: PemegangAkses | null | undefined) =>
  Boolean(user && PERAN_HAPUS.includes(String(user.role)));

/** Dokumen yang dihapus (lunak) satu perusahaan — untuk filter "Tampilkan yang dihapus". */
export function daftarDihapus(jenis: JenisDokumen, org: string) {
  const oleh = (t: string) => `(SELECT name FROM users u WHERE u.id=${t}.deleted_by)`;
  if (jenis === 'invoice') return db.prepare(
    `SELECT i.id, i.number, i.issue_date tanggal, i.total, i.status, i.deleted_at, ${oleh('i')} dihapus_oleh, c.name pelanggan
     FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.organization_id=? AND i.deleted_at IS NOT NULL ORDER BY i.deleted_at DESC LIMIT 200`
  ).all(org) as any[];
  return db.prepare(
    `SELECT p.id, p.number, substr(p.paid_at,1,10) tanggal, p.amount total, p.deleted_at, ${oleh('p')} dihapus_oleh, c.name pelanggan,
       (SELECT group_concat(i.number, ', ') FROM payment_allocations a JOIN invoices i ON i.id=a.invoice_id WHERE a.payment_id=p.id) invoice
     FROM payments p JOIN customers c ON c.id=p.customer_id WHERE p.organization_id=? AND p.deleted_at IS NOT NULL ORDER BY p.deleted_at DESC LIMIT 200`
  ).all(org) as any[];
}

/** Invoice yang sisa tagihannya kembali bila kwitansi ini dihapus (untuk dialog konfirmasi). */
export const alokasiKwitansi = (paymentId: string) => db.prepare(
  'SELECT i.number, a.amount FROM payment_allocations a JOIN invoices i ON i.id=a.invoice_id WHERE a.payment_id=?'
).all(paymentId) as { number: string; amount: number }[];

/** Jumlah kwitansi aktif sebuah invoice (peringatan saat menghapus invoice). */
export const jumlahKwitansiInvoice = (invoiceId: string) => (db.prepare(
  'SELECT count(DISTINCT p.id) c FROM payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.invoice_id=? AND p.deleted_at IS NULL'
).get(invoiceId) as { c: number }).c;

/* ---------- kiriman sekali pakai ---------- */

/**
 * Klaim token form. Kiriman PERTAMA mendapat { baru: true }; kiriman berikutnya dengan token
 * yang sama mendapat { baru: false, dokumenId } (null bila kiriman pertama masih diproses).
 * Token kosong (form lama di tab yang belum dimuat ulang) dibiarkan lewat.
 */
export function klaimKirim(org: string, token: unknown, jenis: string): { baru: boolean; dokumenId: string | null } {
  const t = String(token ?? '').trim();
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(t)) return { baru: true, dokumenId: null };
  const r = db.prepare('INSERT OR IGNORE INTO form_kirim (token, organization_id, jenis, created_at) VALUES (?,?,?,?)').run(t, org, jenis, now());
  if (r.changes) return { baru: true, dokumenId: null };
  const ada = db.prepare('SELECT dokumen_id FROM form_kirim WHERE token=? AND organization_id=?').get(t, org) as { dokumen_id: string | null } | undefined;
  return { baru: false, dokumenId: ada?.dokumen_id ?? null };
}
export function selesaiKirim(token: unknown, dokumenId: string) {
  const t = String(token ?? '').trim();
  if (t) db.prepare('UPDATE form_kirim SET dokumen_id=? WHERE token=?').run(dokumenId, t);
}
/** Kiriman yang GAGAL (mis. isian salah) melepas tokennya supaya form yang diperbaiki bisa dikirim lagi. */
export function lepasKirim(token: unknown) {
  const t = String(token ?? '').trim();
  if (t) db.prepare('DELETE FROM form_kirim WHERE token=? AND dokumen_id IS NULL').run(t);
}

/**
 * Jalankan pembuatan dokumen sekali per token form. Kiriman ulang (klik ganda, refresh
 * setelah POST, tombol Back lalu kirim lagi) tidak membuat dokumen baru — `sudahAda` yang
 * menjawab. Bila pembuatan gagal (isian salah), token dilepas supaya form bisa dikirim lagi.
 */
export function kirimSekali(
  org: string, form: FormData, jenis: string,
  buat: () => { id: string; jawab: Response },
  sudahAda: (dokumenId: string | null) => Response,
): Response {
  const token = form.get('kirimId');
  const klaim = klaimKirim(org, token, jenis);
  if (!klaim.baru) return sudahAda(klaim.dokumenId);
  try {
    const { id, jawab } = buat();
    selesaiKirim(token, id);
    return jawab;
  } catch (e) {
    lepasKirim(token);
    throw e;
  }
}
