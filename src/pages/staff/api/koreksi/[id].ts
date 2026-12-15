import type { APIRoute } from 'astro';
import { aksiPantau, sukses, jalurLokal, idDariUrl } from '../../../../lib/portal';
import { absensiOlehPlatform } from '../../../../lib/karyawanPlatform';

/** Mode pantau: super admin utama menambah, mengoreksi, atau menghapus absensi. */
export const POST: APIRoute = (ctx) => {
  const id = idDariUrl(ctx.url);
  return aksiPantau(`/absen?karyawan=${id}`, ({ sa, form }) => {
    const r = absensiOlehPlatform(sa, id, form);
    return sukses(jalurLokal(form.get('kembali'), `/absen?karyawan=${id}&bulan=${encodeURIComponent(r.tanggal.slice(0, 7))}`), r.pesan);
  })(ctx);
};
