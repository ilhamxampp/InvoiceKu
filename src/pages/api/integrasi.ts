import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { wajib } from '../../lib/akses';
import { simpanIntegrasi, bacaIsianPerangkat } from '../../lib/integrasi';
import { checkbox } from '../../lib/validate';

/** Menyimpan integrasi WhatsApp/Moota perusahaan yang sedang aktif. Khusus admin master. */
export const POST: APIRoute = formHandler('/pengaturan/integrasi', ({ user, form }) => {
  wajib(user, 'integrasi.kelola');
  const teks = (n: string) => String(form.get(n) || '');
  const hasil = simpanIntegrasi(user.organization_id, {
    fonnteToken: teks('fonnteToken'), mootaSecret: teks('mootaSecret'), mootaApiToken: teks('mootaApiToken'),
    ...bacaIsianPerangkat(form),
    hapusFonnte: checkbox(form, 'hapusFonnte'), hapusMoota: checkbox(form, 'hapusMoota'), hapusMootaApi: checkbox(form, 'hapusMootaApi'),
  }, user.id);
  return ok('/pengaturan/integrasi', hasil.berubah ? 'Integrasi disimpan' : 'Tidak ada yang diubah');
});
