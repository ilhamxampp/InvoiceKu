import type { APIRoute } from 'astro';
import { superAdminSaatIni } from '../../../lib/adminAuth';
import { aksesDariAdmin, mulaiPindah } from '../../../lib/permukaan';

/** invoiceku.test/admin → permukaan lain tanpa keluar (hak dari tabel akses_permukaan). */
export const POST: APIRoute = async ({ request }) => {
  const admin = superAdminSaatIni(request);
  if (!admin) return new Response('Silakan masuk', { status: 403 });
  return mulaiPindah(request, aksesDariAdmin(admin.id), 'admin');
};
