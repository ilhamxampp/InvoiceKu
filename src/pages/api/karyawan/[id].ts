import type { APIRoute } from 'astro';
import { formHandler, ok, jalurKembali } from '../../../lib/http';
import { wajib } from '../../../lib/akses';
import { ubahKaryawan, setKaryawanAktif, isiKaryawan } from '../../../lib/karyawan';
import { kirimUlangInfoLogin } from '../../../lib/akunStaff';

/** Ubah data, nonaktifkan, aktifkan, atau kirim ulang info login karyawan. */
export const POST: APIRoute = formHandler((_r, p) => `/karyawan/${p.id}`, async ({ user, form, params }) => {
  wajib(user, 'karyawan.kelola');
  const id = String(params.id);
  const aksi = String(form.get('action') || 'ubah');
  if (aksi === 'kirim-login') return ok(`/karyawan/${id}`, (await kirimUlangInfoLogin(id, user.organization_id, user)).pesan);
  if (aksi === 'nonaktifkan' || aksi === 'aktifkan') {
    const k = setKaryawanAktif(user, id, aksi === 'aktifkan');
    return ok(`/karyawan/${id}`, aksi === 'aktifkan' ? `${k.nama_lengkap} diaktifkan kembali` : `${k.nama_lengkap} dinonaktifkan`);
  }
  if (aksi !== 'ubah') throw new Error('Aksi tidak dikenal');
  const k = ubahKaryawan(user, id, isiKaryawan(form));
  return ok(jalurKembali(form.get('kembali'), '/karyawan', '/karyawan'), `Data ${k.nama_lengkap} disimpan`);
});
