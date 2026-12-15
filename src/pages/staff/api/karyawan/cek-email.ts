import type { APIRoute } from 'astro';
import { penggunaPortal, superAdminPortal } from '../../../../lib/portal';
import { statusEmailKaryawan } from '../../../../lib/karyawan';

/**
 * Validasi langsung di form karyawan staff.invoiceku.test. Superuser hanya untuk perusahaannya;
 * super admin utama (mode pantau) untuk perusahaan yang dipilih di form.
 */
export const GET: APIRoute = ({ request, url }) => {
  const q = url.searchParams;
  const sa = superAdminPortal(request);
  const su = sa ? null : penggunaPortal(request)?.su;
  if (!sa && !su) return Response.json({ error: 'Tidak berhak' }, { status: 403 });
  return Response.json(statusEmailKaryawan(q.get('email') || '', su ? su.org : q.get('org') || '', q.get('kecuali')));
};
