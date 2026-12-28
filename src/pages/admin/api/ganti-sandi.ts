import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman, bacaTokenAdmin } from '../../../lib/adminAuth';
import { gantiSandiSendiri } from '../../../lib/platform';
import { akunTerbatas } from '../../../lib/peranPlatform';

/** Ganti kata sandi sendiri. Kata sandi tidak pernah ditulis ke log/flash. */
export const POST: APIRoute = aksiAdmin('/admin/ganti-sandi', ({ admin, form, request }) => {
  gantiSandiSendiri(admin, { lama: form.get('lama'), baru: form.get('baru'), ulang: form.get('ulang') }, bacaTokenAdmin(request));
  return keHalaman(akunTerbatas(admin)?.beranda || '/admin', 'Kata sandi diganti');
});
