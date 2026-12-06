import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../../lib/http';
import { hapusInvoicePermanen } from '../../../../lib/db';
import { wajib } from '../../../../lib/akses';

/**
 * Hapus permanen satu invoice — admin master dan admin (lihat akses.ts).
 *
 * Konfirmasi nomor diperiksa lagi di server (lihat hapusInvoicePermanen): tombol yang
 * aktif di peramban hanyalah kenyamanan, permintaan bisa saja dikirim tanpa melewatinya.
 */
export const POST: APIRoute = formHandler(
  (_request, params) => `/invoices/${params.id}`,
  ({ user, form, params }) => {
    wajib(user, 'invoice.hapusPermanen');
    const hasil = hapusInvoicePermanen({
      invoiceId: String(params.id || ''),
      organizationId: user.organization_id,
      konfirmasiNomor: String(form.get('konfirmasi') || ''),
      actorId: user.id,
    });
    const ikut = hasil.kwitansiDihapus.length ? ` beserta kwitansi ${hasil.kwitansiDihapus.join(', ')}` : '';
    return ok('/invoices', `Invoice ${hasil.number} dihapus permanen${ikut}`);
  }
);
