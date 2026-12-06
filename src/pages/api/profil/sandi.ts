import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { changePassword } from '../../../lib/db';
import { currentSessionId } from '../../../lib/auth';
import { sandiSchema } from '../../../lib/validate';

export const POST: APIRoute = formHandler('/profil', ({ user, form, request }) => {
  const input = sandiSchema.parse(Object.fromEntries(form));
  // Sesi yang sedang dipakai dipertahankan agar pengguna tidak terlempar ke halaman masuk
  // tepat setelah berhasil mengganti kata sandinya sendiri.
  const { sesiLainDihapus } = changePassword({
    userId: user.id,
    current: input.current,
    next: input.next,
    keepSessionId: currentSessionId(request) || undefined,
  });
  const ekor = sesiLainDihapus > 0
    ? ` ${sesiLainDihapus} sesi lain ikut dikeluarkan.`
    : '';
  return ok('/profil', `Kata sandi berhasil diganti.${ekor}`);
});
