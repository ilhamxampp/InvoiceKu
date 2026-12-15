import type { APIRoute } from 'astro';
import { aksiPantau, aksiSuper, sukses, superAdminPortal } from '../../../lib/portal';
import { tambahOlehPlatform } from '../../../lib/karyawanPlatform';
import { tambahKaryawan, isiKaryawan } from '../../../lib/karyawan';
import { kirimInfoLoginKaryawan, keteranganKirim } from '../../../lib/akunStaff';

/**
 * Tambah karyawan; info login (username + kata sandi) dikirim ke WhatsApp karyawan.
 *   super admin utama → perusahaan yang dipilih (field org)
 *   superuser         → SELALU perusahaannya sendiri; field org dari form diabaikan
 */
const olehSuperAdmin = aksiPantau('/karyawan/baru', async ({ sa, form }) => {
  const r = tambahOlehPlatform(sa, form);
  const wa = keteranganKirim(await kirimInfoLoginKaryawan(r.karyawan, r.sandi));
  return sukses(`/karyawan?org=${r.org}`, `${r.pesan}. ${wa}.`);
});
const olehSuperuser = aksiSuper('/karyawan/baru', async ({ su, form }) => {
  const { karyawan, tertaut, sandi } = tambahKaryawan({ id: su.id, organization_id: su.org, role: su.role, is_master_utama: su.utama }, isiKaryawan(form));
  const wa = keteranganKirim(await kirimInfoLoginKaryawan(karyawan, sandi));
  return sukses('/karyawan?tab=tim', `${karyawan.nama_lengkap} ditambahkan${tertaut ? ' (akun invoiceku.test yang sudah ada ditautkan)' : ''}. ${wa}.`);
});

export const POST: APIRoute = (ctx) => (superAdminPortal(ctx.request) ? olehSuperAdmin : olehSuperuser)(ctx);
