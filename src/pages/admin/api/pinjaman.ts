import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { auditPlatform } from '../../../lib/platform';
import { putuskanPinjaman, LABEL_STATUS_PINJAMAN } from '../../../lib/pinjaman';
import { LABEL_METODE } from '../../../lib/cicilan';
import { kabarTemplate, teksCatatan } from '../../../lib/akunStaff';
import { jalurLokal } from '../../../lib/portal';
import { money } from '../../../lib/format';

/** Super admin: setujui (dengan metode bayar) / tolak, ubah metode bayar, buat jadwal cicilan, atau tandai lunas. */
export const POST: APIRoute = aksiAdmin('/admin/pinjaman', ({ admin, form }) => {
  const aksi = String(form.get('aksi') || '');
  const p = putuskanPinjaman({ id: `platform:${admin.id}`, nama: admin.name }, null, String(form.get('id') || ''), aksi, form.get('catatan'), form.get('metode'));
  const catatan = String(form.get('catatan') || '').trim();
  const metode = LABEL_METODE[p.metode_bayar] || LABEL_METODE.potong_gaji!;
  if (aksi === 'setujui' || aksi === 'tolak') kabarTemplate(p.karyawan_id, p.status === 'disetujui' ? 'pinjaman_disetujui' : 'pinjaman_ditolak', {
    jenis: p.jenis, nominal: money(p.nominal), tenor: p.jenis === 'kasbon' ? '1 kali bayar' : `${p.tenor_bulan} bulan`, metode: metode.toLowerCase(), catatan: teksCatatan(catatan),
  });
  auditPlatform(admin.id, `pinjaman.${aksi}`, p.organization_id, { karyawan: p.nama_lengkap, nominal: p.nominal, metode: p.metode_bayar });
  const pesan = aksi === 'buat-cicilan' ? `Jadwal cicilan pinjaman ${p.nama_lengkap} dibuat`
    : aksi === 'metode' ? `Metode bayar pinjaman ${p.nama_lengkap}: ${metode}`
    : `Pinjaman ${p.nama_lengkap} ${LABEL_STATUS_PINJAMAN[p.status]!.toLowerCase()}`;
  return keHalaman(jalurLokal(form.get('kembali'), '/admin/pinjaman'), pesan);
});
