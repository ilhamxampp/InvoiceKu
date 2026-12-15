import type { APIRoute } from 'astro';
import { aksiPortal, sukses, penggunaPortal, superAdminPortal } from '../../../lib/portal';
import { simpanDokumen, hapusDokumen, responDokumen, jenisSah, karyawanDokumen, JENIS_DOKUMEN } from '../../../lib/dokumenKaryawan';

/**
 * Foto KTP / NPWP karyawan di staff.invoiceku.test.
 *   GET  ?jenis=ktp|npwp            milik karyawan yang login
 *   GET  ?jenis=…&id=<karyawan>     superuser perusahaan karyawan itu, atau akun dashboard admin (mode pantau)
 *   POST jenis + berkas             unggah / ganti milik sendiri (semua karyawan, apa pun perannya)
 *   POST jenis + action=hapus       hapus milik sendiri
 */
export const GET: APIRoute = ({ request, url }) => {
  const jenis = jenisSah(url.searchParams.get('jenis'));
  const id = url.searchParams.get('id');
  if (id) {
    const k = karyawanDokumen(id);
    const p = superAdminPortal(request) ? null : penggunaPortal(request);
    const boleh = superAdminPortal(request) || (p?.su && k && p.su.org === k.organization_id) || (p?.k && k && p.k.id === k.id);
    return boleh ? responDokumen(k, jenis) : new Response('Tidak ada dokumen', { status: 404 });
  }
  const p = penggunaPortal(request);
  return responDokumen(p?.k ? karyawanDokumen(p.k.id) : null, jenis);
};

export const POST = aksiPortal('/profil#dokumen', async ({ k, form }) => {
  const jenis = jenisSah(form.get('jenis'));
  if (!jenis) throw new Error('Jenis dokumen tidak dikenal');
  const data = karyawanDokumen(k.id)!;
  if (String(form.get('action') || '') === 'hapus') {
    hapusDokumen(data, jenis);
    return sukses('/profil#dokumen', `Foto ${JENIS_DOKUMEN[jenis]} dihapus`);
  }
  const f = form.get('berkas');
  await simpanDokumen(data, jenis, f instanceof File ? f : null);
  return sukses('/profil#dokumen', `Foto ${JENIS_DOKUMEN[jenis]} disimpan`);
});
