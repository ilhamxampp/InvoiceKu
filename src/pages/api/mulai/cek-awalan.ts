import type { APIRoute } from 'astro';
import { currentUser } from '../../../lib/auth';
import { cekAwalan, bolehLengkapi } from '../../../lib/pendaftaran';

/** Memeriksa awalan nomor di langkah 2 pendaftaran, sebelum semuanya dikirim. */
export const POST: APIRoute = async ({ request }) => {
  const user = currentUser(request);
  if (!user || !bolehLengkapi(user)) return Response.json({ ok: false, pesan: 'Tidak diizinkan' }, { status: 403 });
  const body = await request.json().catch(() => ({}));
  const besar = (k: string) => String(body[k] || '').trim().toUpperCase();
  const pesan = cekAwalan(user.organization_id, { invoicePrefix: besar('invoicePrefix'), quotePrefix: besar('quotePrefix'), paymentPrefix: besar('paymentPrefix') });
  return Response.json({ ok: !pesan, pesan: pesan || 'Awalan tersedia' });
};
