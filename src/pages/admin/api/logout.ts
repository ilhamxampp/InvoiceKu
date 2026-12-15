import type { APIRoute } from 'astro';
import { hapusCookieAdmin, superAdminSaatIni } from '../../../lib/adminAuth';
import { auditPlatform } from '../../../lib/platform';

/** Keluar dari portal: sesi super admin dihapus dari database dan cookie-nya dikosongkan. */
export const POST: APIRoute = async ({ request }) => {
  const admin = superAdminSaatIni(request);
  if (admin) auditPlatform(admin.id, 'logout');
  return new Response(null, { status: 303, headers: { Location: '/admin/login?success=' + encodeURIComponent('Anda sudah keluar'), 'Set-Cookie': hapusCookieAdmin(request) } });
};
