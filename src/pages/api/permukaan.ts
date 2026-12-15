import type { APIRoute } from 'astro';
import { currentUser } from '../../lib/auth';
import { aksesDariUser, mulaiPindah } from '../../lib/permukaan';

/** invoiceku.test → permukaan lain tanpa keluar (hak dari tabel akses_permukaan). */
export const POST: APIRoute = async ({ request }) => {
  const u = currentUser(request);
  if (!u) return new Response('Silakan masuk', { status: 403 });
  return mulaiPindah(request, aksesDariUser(u.id), 'invoiceku');
};
