import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { tambahPerusahaanDenganPemilik, kirimLoginPemilik, isianPemilikDariForm } from '../../../lib/platform';

/**
 * Perusahaan baru + akun Pemilik + data karyawan Pemilik (wajib, satu transaksi), dan kirim info login pemilik ke
 * WhatsApp. Semua tingkatan super admin (termasuk Owner) boleh menambah perusahaan.
 */
export const POST: APIRoute = aksiAdmin('/admin/perusahaan/baru', async ({ admin, form }) => {
  if (String(form.get('action') || '') === 'kirim-login-pemilik') {
    const org = String(form.get('org') || '');
    const r = await kirimLoginPemilik(admin, org);
    return keHalaman(`/admin/perusahaan/${org}`, `Info login pemilik dikirim ke WhatsApp ${r.nomor}${r.sandiBaru ? ' dengan kata sandi BARU (yang lama tidak berlaku)' : ''}. ${r.pesan}`);
  }
  const { org, akun } = tambahPerusahaanDenganPemilik(admin, {
    name: form.get('name'), ...isianPemilikDariForm(form),
  });
  return keHalaman(`/admin/perusahaan/${org.id}?baru=1`, `Perusahaan "${org.name}" dibuat beserta akun Pemilik ${akun.email} dan data karyawannya. Kirim info loginnya ke WhatsApp lewat tombol di bawah.`);
});
