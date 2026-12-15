import type { APIRoute } from 'astro';
import { aksiAdmin } from '../../../../lib/adminAuth';
import { masukSebagaiPerusahaan } from '../../../../lib/platform';
import { sessionCookie } from '../../../../lib/auth';

/**
 * Masuk ke aplikasi sebuah perusahaan sebagai Admin master-nya. Cookie sesi aplikasi
 * (invoiceku_session) diganti dengan sesi baru bertanda super admin; aktivitas dicatat.
 */
export const POST: APIRoute = aksiAdmin('/admin/perusahaan', ({ admin, params, request, form }) => {
  const sesi = masukSebagaiPerusahaan(admin, String(params.id));
  // "Lengkapi data" dari daftar perusahaan → langsung ke form profil perusahaan.
  const ke = form.get('ke') === '/mulai' ? '/mulai' : '/';
  return new Response(null, { status: 303, headers: { Location: ke, 'Set-Cookie': sessionCookie(sesi.sessionId, sesi.expires, request) } });
});
