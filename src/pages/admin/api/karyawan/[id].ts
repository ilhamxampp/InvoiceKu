import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../../lib/adminAuth';
import { ubahOlehPlatform, hapusOlehPlatform } from '../../../../lib/karyawanPlatform';
import { jalurKembali } from '../../../../lib/http';

/**
 * Ubah data, nonaktifkan, aktifkan, atau hapus permanen karyawan perusahaan mana pun.
 * Ubah data: semua akun dashboard admin termasuk Owner; nonaktifkan/aktifkan/hapus bukan
 * untuk Owner (dicek di karyawanPlatform.ts).
 */
export const POST: APIRoute = aksiAdmin((p) => `/admin/karyawan/${p.id}`, ({ admin, form, params }) => {
  const id = String(params.id);
  if (String(form.get('action') || '') === 'hapus') {
    const r = hapusOlehPlatform(admin, id, String(form.get('konfirmasi') || ''));
    return keHalaman(`/admin/karyawan?org=${r.org}`, r.pesan);
  }
  const aksi = String(form.get('action') || 'ubah');
  const r = ubahOlehPlatform(admin, id, form, { tanpaRahasia: true });
  // Setelah simpan data → kembali ke daftar karyawan (dengan filter/pencarian asal bila ada).
  const kembali = jalurKembali(form.get('kembali'), '/admin/karyawan', aksi === 'ubah' ? '/admin/karyawan' : `/admin/karyawan/${id}`);
  return keHalaman(kembali, r.pesan);
});
