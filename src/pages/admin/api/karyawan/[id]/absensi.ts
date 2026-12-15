import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../../../lib/adminAuth';
import { wajibUbahData } from '../../../../../lib/platform';
import { absensiOlehPlatform } from '../../../../../lib/karyawanPlatform';

/** Super admin utama menambah, mengoreksi, atau menghapus absensi karyawan mana pun. */
export const POST: APIRoute = aksiAdmin((p) => `/admin/karyawan/${p.id}/absensi`, ({ admin, form, params }) => {
  wajibUbahData(admin);
  const id = String(params.id);
  const r = absensiOlehPlatform(admin, id, form);
  return keHalaman(`/admin/karyawan/${id}/absensi?bulan=${encodeURIComponent(r.tanggal.slice(0, 7))}`, r.pesan);
});
