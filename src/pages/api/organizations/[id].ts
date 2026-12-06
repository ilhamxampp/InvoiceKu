import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { updateKop, updateOperasional, setOrganizationLogo } from '../../../lib/db';
import { adaBerkas, checkbox, logoDataUri } from '../../../lib/validate';
import { wajib } from '../../../lib/akses';

/**
 * Dua aksi pada identitas perusahaan:
 *
 *   kop          kop surat (nama, logo, alamat, NIB, NPWP, status PKP) — Master Admin
 *   operasional  penomoran, tempo, penanda tangan bawaan — Master Admin
 *
 * Perubahan hanya boleh menyasar perusahaan milik sesi.
 */
export const POST: APIRoute = formHandler('/pengaturan', async ({ user, form, params }) => {
  const id = String(params.id || '');
  const action = String(form.get('action') || '');

  // Pengaturan hanya untuk perusahaan milik sesi; id perusahaan lain di URL = 403.
  if (id !== user.organization_id) return new Response('Pengaturan hanya untuk perusahaan Anda sendiri', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const teks = (nama: string) => String(form.get(nama) || '');

  if (action === 'kop') {
    wajib(user, 'kop.ubah');
    // Berkas diperiksa sebelum apa pun disimpan. Kalau logo ditolak setelah identitas
    // tersimpan, pengguna melihat pesan gagal padahal separuh perubahannya sudah masuk.
    const berkas = form.get('logo');
    const logoBaru = adaBerkas(berkas) ? await logoDataUri(berkas) : null;
    const org = updateKop(id, {
      name: teks('name'),
      email: teks('email'),
      phone: teks('phone'),
      address: teks('address'),
      letterCity: teks('letterCity'),
      nib: teks('nib'),
      npwp: teks('npwp'),
      taxStatus: teks('taxStatus') || 'pkp',
      singkatan: form.has('singkatan') ? teks('singkatan') : undefined,
      zona: form.has('zona') ? teks('zona') : undefined,
    }, user.id);
    if (logoBaru) setOrganizationLogo(id, logoBaru, user.id);
    else if (checkbox(form, 'hapusLogo')) setOrganizationLogo(id, null, user.id);
    return ok('/pengaturan', `Kop "${org.name}" disimpan`);
  }

  if (action === 'operasional') {
    wajib(user, 'pengaturan.operasional');
    const org = updateOperasional(id, {
      invoicePrefix: teks('invoicePrefix'),
      paymentPrefix: teks('paymentPrefix'),
      paymentTerms: Number(form.get('paymentTerms') || 14),
      signerName: teks('signerName'),
      signerTitle: teks('signerTitle'),
      lokasiBawaan: form.has('lokasiBawaan') ? teks('lokasiBawaan') : undefined,
    }, user.id);
    return ok('/pengaturan', `Pengaturan operasional "${org.name}" disimpan`);
  }
  throw new Error('Aksi tidak dikenal');
});
