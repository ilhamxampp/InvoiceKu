import type { APIRoute } from 'astro';
import { clearSession, currentUser } from '../../../lib/auth';
import { keluarDariPerusahaan } from '../../../lib/platform';

/**
 * "Kembali ke portal admin" dari sesi masuk-sebagai-perusahaan: sesi aplikasinya ditutup
 * (dihapus dari database), lalu kembali ke /admin/perusahaan. Sesi portal /admin sendiri
 * tidak tersentuh, jadi super admin langsung berada di portal lagi.
 */
export const POST: APIRoute = ({ request }) => {
  const user = currentUser(request);
  if (user?.oleh_super_admin) keluarDariPerusahaan(user.oleh_super_admin, user.organization_id);
  const tujuan = user?.oleh_super_admin ? '/admin/perusahaan' : '/login';
  return new Response(null, { status: 303, headers: { Location: tujuan, 'Set-Cookie': clearSession(request) } });
};
