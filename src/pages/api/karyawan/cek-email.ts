import type { APIRoute } from 'astro';
import { currentUser } from '../../../lib/auth';
import { boleh } from '../../../lib/akses';
import { statusEmailKaryawan } from '../../../lib/karyawan';

/** Validasi langsung di form karyawan (invoiceku.test): status email untuk perusahaan aktif. */
export const GET: APIRoute = ({ request, url }) => {
  const user = currentUser(request);
  if (!user || !boleh(user, 'karyawan.kelola')) return Response.json({ error: 'Tidak berhak' }, { status: 403 });
  return Response.json(statusEmailKaryawan(url.searchParams.get('email') || '', user.organization_id, url.searchParams.get('kecuali')));
};
