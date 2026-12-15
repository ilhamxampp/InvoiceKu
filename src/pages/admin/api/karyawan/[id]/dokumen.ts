import type { APIRoute } from 'astro';
import { superAdminSaatIni } from '../../../../../lib/adminAuth';
import { responDokumen, jenisSah, karyawanDokumen } from '../../../../../lib/dokumenKaryawan';

/** Foto KTP / NPWP karyawan untuk akun dashboard admin (semua perusahaan; Owner ikut melihat). */
export const GET: APIRoute = ({ request, params, url }) => {
  if (!superAdminSaatIni(request)) return new Response('Tidak ada dokumen', { status: 404 });
  return responDokumen(karyawanDokumen(String(params.id)), jenisSah(url.searchParams.get('jenis')));
};
