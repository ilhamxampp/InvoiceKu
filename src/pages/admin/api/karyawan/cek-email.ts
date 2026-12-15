import type { APIRoute } from 'astro';
import { superAdminSaatIni } from '../../../../lib/adminAuth';
import { statusEmailKaryawan } from '../../../../lib/karyawan';

/** Validasi langsung di form karyawan portal /admin (semua super admin). */
export const GET: APIRoute = ({ request, url }) => {
  const admin = superAdminSaatIni(request);
  if (!admin) return Response.json({ error: 'Tidak berhak' }, { status: 403 });
  const q = url.searchParams;
  return Response.json(statusEmailKaryawan(q.get('email') || '', q.get('org') || '', q.get('kecuali')));
};
