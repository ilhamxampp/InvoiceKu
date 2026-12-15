import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../../lib/adminAuth';
import { auditPlatform } from '../../../../lib/platform';
import { kirimUlangInfoLogin } from '../../../../lib/akunStaff';

/**
 * Kirim ulang info login (username + kata sandi BARU) ke WhatsApp karyawan perusahaan mana pun.
 * Semua akun dashboard admin — termasuk Owner, yang juga boleh menambah karyawan.
 */
export const POST: APIRoute = aksiAdmin((p) => `/admin/karyawan/${p.id}`, async ({ admin, params }) => {
  const id = String(params.id);
  const r = await kirimUlangInfoLogin(id, null, { id: admin.id, platform: true });
  auditPlatform(admin.id, 'karyawan.kirim_login', id, { nama: r.nama, org: r.org });
  return keHalaman(`/admin/karyawan/${id}`, r.pesan);
});
