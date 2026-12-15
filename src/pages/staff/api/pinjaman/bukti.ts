import type { APIRoute } from 'astro';
import { aksiPortal, sukses, penggunaPortal, superAdminPortal, jalurLokal } from '../../../../lib/portal';
import { getCicilan, responBukti, kirimBukti } from '../../../../lib/cicilan';

/**
 * Bukti transfer cicilan di staff.invoiceku.test.
 *   GET  ?id=<cicilan>   karyawan pemilik cicilan, superuser perusahaannya, atau akun dashboard admin
 *                        (mode pantau). Selain itu 404 — tidak membocorkan ada/tidaknya berkas.
 *   POST id + bukti + tanggal (dd/mm/yyyy) + catatan   karyawan mengirim / mengganti bukti miliknya.
 */
export const GET: APIRoute = ({ request, url }) => {
  const c = getCicilan(String(url.searchParams.get('id') || ''));
  if (!c) return new Response('Tidak ada bukti', { status: 404 });
  const sa = superAdminPortal(request);
  const p = sa ? null : penggunaPortal(request);
  const boleh = Boolean(sa || (p?.k && p.k.id === c.karyawan_id) || (p?.su && p.su.org === c.organization_id));
  return boleh ? responBukti(c) : new Response('Tidak ada bukti', { status: 404 });
};

export const POST = aksiPortal('/pinjaman', async ({ k, form }) => {
  const f = form.get('bukti');
  const c = await kirimBukti(k, form.get('id'), f instanceof File ? f : null, form.get('tanggal'), form.get('catatan'));
  return sukses(jalurLokal(form.get('kembali'), `/pinjaman/${c.pinjaman_id}`), `Bukti bayar cicilan ke-${c.urutan} terkirim — menunggu verifikasi`);
});
