import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { wajib } from '../../lib/akses';
import { tambahKaryawan, isiKaryawan } from '../../lib/karyawan';
import { kirimInfoLoginKaryawan, keteranganKirim } from '../../lib/akunStaff';

/** Admin perusahaan menambah karyawan; info login dikirim ke WhatsApp karyawan. */
export const POST: APIRoute = formHandler('/karyawan/baru', async ({ user, form }) => {
  wajib(user, 'karyawan.kelola');
  const { karyawan, tertaut, sandi } = tambahKaryawan(user, isiKaryawan(form));
  const wa = keteranganKirim(await kirimInfoLoginKaryawan(karyawan, sandi));
  return ok('/karyawan', tertaut
    ? `${karyawan.nama_lengkap} ditambahkan dan ditautkan ke akun ${karyawan.email} yang sudah ada. ${wa}.`
    : `${karyawan.nama_lengkap} ditambahkan. ${wa}.`);
});
