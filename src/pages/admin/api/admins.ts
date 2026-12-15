import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { tambahSuperAdmin, LABEL_PERAN_PLATFORM } from '../../../lib/platform';

/** Super admin tambahan (Owner / Super admin) — oleh super admin utama. */
export const POST: APIRoute = aksiAdmin('/admin/admins', ({ admin, form }) => {
  const teks = (n: string) => String(form.get(n) || '');
  const baru = tambahSuperAdmin(admin, { name: teks('name'), email: teks('email'), password: teks('password'), peran: teks('peran'), phone: teks('phone') });
  return keHalaman('/admin/admins', `${LABEL_PERAN_PLATFORM[baru.peran] || 'Super admin'} ${baru.email} ditambahkan`);
});
