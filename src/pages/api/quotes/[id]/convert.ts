import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../../lib/http';
import { convertQuote } from '../../../../lib/db';

export const POST: APIRoute = formHandler('/quotes', ({ user, params }) => {
  const invoice = convertQuote(params.id!, user.organization_id, user.id);
  return ok(`/invoices/${invoice.id}`, `Penawaran dikonversi menjadi invoice ${invoice.number}`);
});
