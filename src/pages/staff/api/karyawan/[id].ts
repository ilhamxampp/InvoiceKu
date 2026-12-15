import type { APIRoute } from 'astro';
import { aksiPantau, aksiSuper, sukses, idDariUrl, superAdminPortal } from '../../../../lib/portal';
import { ubahOlehPlatform } from '../../../../lib/karyawanPlatform';
import { ubahKaryawan, setKaryawanAktif, isiKaryawan } from '../../../../lib/karyawan';
import { kirimUlangInfoLogin } from '../../../../lib/akunStaff';
import { jalurKembali } from '../../../../lib/http';

/**
 * Ubah / nonaktifkan / aktifkan karyawan.
 *   super admin utama → karyawan perusahaan mana pun
 *   superuser         → hanya karyawan perusahaannya (fungsi karyawan.ts menyaring dengan org)
 */
export const POST: APIRoute = (ctx) => {
  const id = idDariUrl(ctx.url);
  if (superAdminPortal(ctx.request)) {
    return aksiPantau(`/karyawan/${id}`, ({ sa, form }) => {
      const aksi = String(form.get('action') || 'ubah');
      const pesan = ubahOlehPlatform(sa, id, form).pesan;
      return sukses(aksi === 'ubah' ? jalurKembali(form.get('kembali'), '/karyawan', '/karyawan') : `/karyawan/${id}`, pesan);
    })(ctx);
  }
  return aksiSuper(`/karyawan/${id}`, async ({ su, form }) => {
    const aktor = { id: su.id, organization_id: su.org, role: su.role, is_master_utama: su.utama };
    const aksi = String(form.get('action') || 'ubah');
    if (aksi === 'kirim-login') return sukses(`/karyawan/${id}`, (await kirimUlangInfoLogin(id, su.org, aktor)).pesan);
    if (aksi === 'nonaktifkan' || aksi === 'aktifkan') {
      const k = setKaryawanAktif(aktor, id, aksi === 'aktifkan');
      return sukses(`/karyawan/${id}`, aksi === 'aktifkan' ? `${k.nama_lengkap} diaktifkan kembali` : `${k.nama_lengkap} dinonaktifkan`);
    }
    if (aksi !== 'ubah') throw new Error('Aksi tidak dikenal');
    const k = ubahKaryawan(aktor, id, isiKaryawan(form), { oleh: su.id, nama: su.nama, sumber: 'staff' });
    return sukses(jalurKembali(form.get('kembali'), '/karyawan', '/karyawan?tab=tim'), `Data ${k.nama_lengkap} disimpan`);
  })(ctx);
};
