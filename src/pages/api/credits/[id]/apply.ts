import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../../lib/http';
import { applyCredit } from '../../../../lib/db';
import { money } from '../../../../lib/format';

/** Memakai credit untuk mengurangi sisa tagihan sebuah invoice. */
export const POST: APIRoute = formHandler(
  (_req, params) => `/credits/${params.id}`,
  ({ user, form, params }) => {
    const invoiceId = String(form.get('invoiceId') || '');
    const hasil = applyCredit({
      creditId: String(params.id || ''),
      invoiceId,
      amount: Math.round(Number(form.get('amount') || 0)),
      organizationId: user.organization_id,
      actorId: user.id,
    });

    // Kembali ke tempat tombolnya ditekan: halaman invoice atau halaman credit.
    const back = String(form.get('back') || '');
    const tujuan = /^\/[^/\\]/.test(back) ? back : `/invoices/${invoiceId}`;
    return ok(tujuan, `${money(hasil.applied)} dari ${hasil.credit.number} dipakai untuk ${hasil.invoice.number}`);
  }
);
