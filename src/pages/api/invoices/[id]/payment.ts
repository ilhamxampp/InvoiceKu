import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../../lib/http';
import { getInvoice, recordPayment, invoiceAdaJasa } from '../../../../lib/db';
import { paymentSchema, parseNominalDanPph } from '../../../../lib/validate';
import { money } from '../../../../lib/format';
import { kirimSekali } from '../../../../lib/dokumenHapus';

export const POST: APIRoute = formHandler(
  (_request, params) => `/invoices/${params.id}`,
  ({ user, form, params }) => kirimSekali(user.organization_id, form, 'payment', () => {
    const invoice = getInvoice(params.id!);
    if (!invoice || invoice.organization_id !== user.organization_id) throw new Error('Invoice tidak ditemukan');
    const input = paymentSchema.parse({ ...Object.fromEntries(form), invoiceId: invoice.id });
    const { nominal, pph } = parseNominalDanPph(form, invoiceAdaJasa(invoice.id));
    const updated = recordPayment({
      organizationId: user.organization_id,
      customerId: invoice.customer_id,
      invoiceId: invoice.id,
      amount: nominal,
      pph,
      method: input.method,
      reference: input.reference,
      number: input.number,
      // Penanda tangan kwitansi: pengguna yang mencatat pembayaran ini.
      signerName: user.name,
      signerTitle: user.job_title,
      actorId: user.id,
    });
    const diterima = nominal - (pph?.amount ?? 0);
    return { id: updated.paymentId, jawab: ok(`/invoices/${invoice.id}`, `Pembayaran ${money(diterima)} dicatat · menunggu verifikasi`) };
  }, () => ok(`/invoices/${params.id}`, 'Pembayaran ini sudah tercatat — kiriman ganda diabaikan')),
);
