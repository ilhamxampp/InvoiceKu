import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../../lib/http';
import { wajib } from '../../../../lib/akses';
import { simpanAbsensiAdmin, hapusAbsensiAdmin } from '../../../../lib/karyawan';

/** Admin menambah, mengoreksi, atau menghapus absensi satu hari seorang karyawan. */
export const POST: APIRoute = formHandler((_r, p) => `/karyawan/${p.id}/absensi`, ({ user, form, params }) => {
  wajib(user, 'karyawan.kelola');
  const id = String(params.id);
  const t = (n: string) => String(form.get(n) || '');
  const tanggal = t('tanggal');
  const kembali = `/karyawan/${id}/absensi?bulan=${encodeURIComponent(tanggal.slice(0, 7))}`;
  if (t('action') === 'hapus') {
    hapusAbsensiAdmin(user, id, tanggal);
    return ok(kembali, `Absensi ${tanggal} dihapus`);
  }
  simpanAbsensiAdmin(user, id, { tanggal, masuk: t('masuk'), pulang: t('pulang'), catatan: t('catatan') });
  return ok(kembali, `Absensi ${tanggal} disimpan`);
});
