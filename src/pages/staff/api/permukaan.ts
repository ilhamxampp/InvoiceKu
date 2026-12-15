import type { APIRoute } from 'astro';
import { currentSessionId } from '../../../lib/auth';
import { aksesDariUser, mulaiPindah, userDariSesi } from '../../../lib/permukaan';

/** staff.invoiceku.test → permukaan lain tanpa keluar (hak dari tabel akses_permukaan). */
export const POST: APIRoute = async ({ request }) => {
  const userId = userDariSesi(currentSessionId(request));
  if (!userId) return new Response('Silakan masuk', { status: 403 });
  return mulaiPindah(request, aksesDariUser(userId), 'staff');
};
