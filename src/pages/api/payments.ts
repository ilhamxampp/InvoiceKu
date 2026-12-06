import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { getInvoice, recordPayment, invoiceAdaJasa } from '../../lib/db';
import { paymentSchema, parseNominalDanPph } from '../../lib/validate';
import { money } from '../../lib/format';
import { kirimSekali } from '../../lib/dokumenHapus';

export const POST: APIRoute = formHandler('/payments', ({ user, form }) => kirimSekali(user.organization_id, form, 'payment', () => {
  const input = paymentSchema.parse(Object.fromEntries(form));
  const invoice = getInvoice(input.invoiceId);
  if (!invoice || invoice.organization_id !== user.organization_id) throw new Error('Invoice tidak ditemukan');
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
    signerName: user.name,
    signerTitle: user.job_title,
    actorId: user.id,
  });
  const diterima = nominal - (pph?.amount ?? 0);
  return { id: updated.paymentId, jawab: ok('/payments', `Pembayaran ${money(diterima)} untuk ${updated.number} dicatat · menunggu verifikasi`) };
}, () => ok('/payments', 'Pembayaran ini sudah tercatat — kiriman ganda diabaikan')));
