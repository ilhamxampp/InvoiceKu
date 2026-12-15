import type { APIRoute } from 'astro';
import { currentUser } from '../../../../lib/auth';
import { boleh } from '../../../../lib/akses';
import { responDokumen, jenisSah, karyawanDokumen } from '../../../../lib/dokumenKaryawan';

/** Foto KTP / NPWP karyawan untuk pengelola karyawan (invoiceku.test), hanya karyawan perusahaannya. */
export const GET: APIRoute = ({ request, params, url }) => {
  const user = currentUser(request);
  const k = karyawanDokumen(String(params.id));
  if (!user || !boleh(user, 'karyawan.kelola') || !k || k.organization_id !== user.organization_id) return new Response('Tidak ada dokumen', { status: 404 });
  return responDokumen(k, jenisSah(url.searchParams.get('jenis')));
};
