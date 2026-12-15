import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { currentSessionId } from '../../lib/auth';
import { buatPerusahaan, switchOrganization } from '../../lib/db';
import { wajib } from '../../lib/akses';

/**
 * Membuat perusahaan baru beserta admin master pertamanya — khusus master utama.
 *
 * Setelah dibuat, sesi master utama langsung berpindah ke sana supaya ia bisa melengkapi
 * kop dan rekeningnya, atau menyerahkannya ke admin master yang baru dibuat.
 */
export const POST: APIRoute = formHandler('/perusahaan', ({ user, form, request }) => {
  wajib(user, 'perusahaan.buat');
  const teks = (nama: string) => String(form.get(nama) || '');

  const { org, akun } = buatPerusahaan(
    {
      name: teks('name'),
      email: teks('email'),
      phone: teks('phone'),
      address: teks('address'),
      letterCity: teks('letterCity'),
      nib: teks('nib'),
      npwp: teks('npwp'),
      taxStatus: teks('taxStatus') || 'pkp',
      invoicePrefix: teks('invoicePrefix'),
      quotePrefix: teks('quotePrefix'),
      paymentPrefix: teks('paymentPrefix'),
      paymentTerms: Number(form.get('paymentTerms') || 14),
    },
    {
      name: teks('adminName'),
      email: teks('adminEmail'),
      password: teks('adminPassword'),
      jobTitle: teks('adminJobTitle'),
    },
    user.id
  );

  const sessionId = currentSessionId(request);
  if (sessionId) switchOrganization(sessionId, user.id, org.id);

  return ok('/perusahaan', `Perusahaan "${org.name}" dibuat dengan super admin ${akun.email}`);
});
