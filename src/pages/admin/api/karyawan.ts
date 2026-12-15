import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { tambahOlehPlatform } from '../../../lib/karyawanPlatform';
import { kirimInfoLoginKaryawan, keteranganKirim } from '../../../lib/akunStaff';

/** Super admin (utama, Owner, super admin) menambah karyawan; info login dikirim lewat WhatsApp. */
export const POST: APIRoute = aksiAdmin('/admin/karyawan/baru', async ({ admin, form }) => {
  const r = tambahOlehPlatform(admin, form, { tanpaRahasia: true });
  const wa = keteranganKirim(await kirimInfoLoginKaryawan(r.karyawan, r.sandi));
  return keHalaman(`/admin/karyawan?org=${r.org}`, `${r.pesan}. ${wa}.`);
});
