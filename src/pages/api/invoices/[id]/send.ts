import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../../lib/http';
import { sendInvoice } from '../../../../lib/db';

export const POST: APIRoute = formHandler(
  (_request, params) => `/invoices/${params.id}`,
  ({ user, params }) => {
    const invoice = sendInvoice(params.id!, user.organization_id, user.id);
    return ok(`/invoices/${invoice.id}`, `Invoice ${invoice.number} ditandai terkirim dan notifikasi masuk antrean`);
  },
);
