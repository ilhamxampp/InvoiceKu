import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { wajib } from '../../lib/akses';
import { simpanIntegrasi } from '../../lib/integrasi';
import { checkbox } from '../../lib/validate';

/** Menyimpan integrasi WhatsApp perusahaan yang sedang aktif. Khusus Master Admin. */
export const POST: APIRoute = formHandler('/pengaturan/integrasi', ({ user, form }) => {
  wajib(user, 'integrasi.kelola');
  const teks = (n: string) => String(form.get(n) || '');
  const hasil = simpanIntegrasi(user.organization_id, {
    fonnteToken: teks('fonnteToken'), hapusFonnte: checkbox(form, 'hapusFonnte'),
  }, user.id);
  return ok('/pengaturan/integrasi', hasil.berubah ? 'Integrasi disimpan' : 'Tidak ada yang diubah');
});
