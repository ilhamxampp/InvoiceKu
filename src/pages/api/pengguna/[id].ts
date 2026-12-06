import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { ubahPengguna, hapusPengguna } from '../../../lib/db';
import { wajib, peranValid, peranYangBisaDikelola, masterUtama, bolehUbahPeran } from '../../../lib/akses';

/**
 * Mengubah atau menghapus satu akun di perusahaan yang sedang aktif.
 *
 * Batas role diperiksa di lapisan data (ubahPengguna/hapusPengguna) terhadap daftar
 * yang dihitung di sini dari role pengguna yang sedang masuk — bukan dari isi form.
 */
export const POST: APIRoute = formHandler('/pengguna', ({ user, form, params }) => {
  wajib(user, 'pengguna.kelola');
  const id = String(params.id || '');
  const teks = (nama: string) => String(form.get(nama) || '');
  const bolehDikelola = peranYangBisaDikelola(user);
  const aktorMasterUtama = masterUtama(user);

  if (teks('action') === 'delete') {
    const akun = hapusPengguna({ userId: id, organizationId: user.organization_id, bolehDikelola, aktorMasterUtama, actorId: user.id });
    return ok('/pengguna', `Akun ${akun.email} dihapus`);
  }

  const role = teks('role');
  if (!peranValid(role)) throw new Error('Role tidak dikenal');
  const akun = ubahPengguna({
    userId: id,
    organizationId: user.organization_id,
    name: teks('name'),
    email: teks('email'),
    jobTitle: teks('jobTitle'),
    password: teks('password'),
    role,
    bolehDikelola,
    aktorMasterUtama,
    actorId: user.id,
    bolehUbahPeran: bolehUbahPeran(user),
    namaAktor: user.name,
  });
  return ok('/pengguna', `Akun ${akun.email} diperbarui`);
});
