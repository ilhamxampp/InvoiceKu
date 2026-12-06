import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../../lib/http';
import { wajib } from '../../../../lib/akses';
import { verifikasiPembayaran, tolakPembayaran } from '../../../../lib/db';
import { money } from '../../../../lib/format';

/**
 * Verifikasi pembayaran oleh Master Admin / Admin.
 *   action=verifikasi  pembayaran sah: sisa tagihan invoice berkurang, invoice bisa menjadi Lunas
 *   action=tolak       pembayaran tidak sah (wajib alasan): invoice tidak berubah
 */
const kembali = (nilai: FormDataEntryValue | null, bawaan: string) => {
  const v = String(nilai || '');
  // Hanya jalur lokal ("/…"), bukan "//host" atau "/\host" — mencegah open redirect.
  return v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') ? v : bawaan;
};

export const POST: APIRoute = formHandler('/payments', ({ user, form, params }) => {
  wajib(user, 'pembayaran.verifikasi');
  const back = kembali(form.get('back'), '/payments');
  const action = String(form.get('action') || '');
  if (action === 'verifikasi') {
    const { payment, invoice } = verifikasiPembayaran({ paymentId: params.id!, organizationId: user.organization_id, actorId: user.id });
    return ok(back, `Pembayaran ${payment.number} (${money(payment.amount)}) diverifikasi · ${invoice.balance === 0 ? 'invoice lunas' : `sisa ${money(invoice.balance)}`}`);
  }
  if (action === 'tolak') {
    const { payment } = tolakPembayaran({ paymentId: params.id!, organizationId: user.organization_id, alasan: String(form.get('alasan') || ''), actorId: user.id });
    return ok(back, `Pembayaran ${payment.number} ditolak`);
  }
  throw new Error('Aksi tidak dikenal');
});
