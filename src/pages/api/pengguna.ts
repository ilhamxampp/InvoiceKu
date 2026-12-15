import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { buatPengguna, buatMasterUtama } from '../../lib/db';
import { wajib, peranValid, peranYangBisaDikelola, LABEL_PERAN } from '../../lib/akses';

/**
 * Membuat akun di perusahaan yang sedang aktif.
 *
 * Role yang boleh diberikan bergantung pada role pembuatnya (akses.ts): admin master
 * semua role, pemilik hanya admin. Akun master utama tambahan hanya bisa dibuat oleh
 * master utama, lewat `jenis=master-utama`.
 */
export const POST: APIRoute = formHandler('/pengguna', ({ user, form }) => {
  const teks = (nama: string) => String(form.get(nama) || '');
  const akun = { name: teks('name'), email: teks('email'), password: teks('password'), jobTitle: teks('jobTitle') };

  if (teks('jenis') === 'master-utama') {
    wajib(user, 'masterUtama.kelola');
    const baru = buatMasterUtama({ ...akun, organizationId: user.organization_id, actorId: user.id });
    return ok('/perusahaan', `Master utama ${baru.email} dibuat`);
  }

  wajib(user, 'pengguna.kelola');
  const role = teks('role');
  if (!peranValid(role) || !peranYangBisaDikelola(user).includes(role)) {
    throw new Error('Anda tidak punya hak untuk memberikan role itu');
  }
  const baru = buatPengguna({ ...akun, organizationId: user.organization_id, role, actorId: user.id });
  return ok('/pengguna', `Akun ${LABEL_PERAN[role]} ${baru.email} dibuat`);
});
