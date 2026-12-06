import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../../lib/http';
import { cancelInvoice } from '../../../../lib/db';

export const POST: APIRoute = formHandler(
  (_request, params) => `/invoices/${params.id}`,
  ({ user, params, form }) => {
    const invoice = cancelInvoice(params.id!, user.organization_id, user.id);
    // Dibatalkan dari daftar invoice: kembali ke daftar yang sama (hanya jalur di dalam /invoices).
    const back = String(form.get('back') || '');
    const tujuan = /^\/invoices(\?|$)/.test(back) ? back : `/invoices/${invoice.id}`;
    return ok(tujuan, `Invoice ${invoice.number} dibatalkan`);
  },
);
