import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { tambahSuperAdmin, tambahAkunTerbatas, labelPeranPlatform, LABEL_PERAN_PLATFORM } from '../../../lib/platform';

/** Super admin tambahan (Owner / Super admin) — oleh super admin utama. */
export const POST: APIRoute = aksiAdmin('/admin/admins', ({ admin, form }) => {
  const teks = (n: string) => String(form.get(n) || '');
  // v52: akun peran terbatas (mis. Pengelola API) — nama pengguna, wajib ganti kata sandi, cakupan kosong.
  if (teks('jenis') === 'terbatas') {
    const a = tambahAkunTerbatas(admin, { name: teks('name'), namaPengguna: teks('nama_pengguna'), email: teks('email'), password: teks('password'), peran: teks('peran') });
    return keHalaman('/admin/admins', `${labelPeranPlatform(a)} ${a.nama_pengguna} ditambahkan — tetapkan cakupan perusahaannya`);
  }
  const baru = tambahSuperAdmin(admin, { name: teks('name'), email: teks('email'), password: teks('password'), peran: teks('peran'), phone: teks('phone') });
  return keHalaman('/admin/admins', `${LABEL_PERAN_PLATFORM[baru.peran] || 'Super admin'} ${baru.email} ditambahkan`);
});
