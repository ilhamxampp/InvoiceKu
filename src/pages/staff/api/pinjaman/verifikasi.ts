import { aksiSuper, sukses, jalurLokal } from '../../../../lib/portal';
import { verifikasiCicilan } from '../../../../lib/cicilan';
import { kabarTemplate } from '../../../../lib/akunStaff';
import { namaBulan } from '../../../../lib/periode';
import { money } from '../../../../lib/format';

/** Superuser: setujui / tolak bukti transfer cicilan karyawan di perusahaannya sendiri (su.org). */
export const POST = aksiSuper('/pinjaman?tab=tim', ({ su, form }) => {
  const setuju = String(form.get('aksi') || '') === 'setujui';
  const c = verifikasiCicilan({ oleh: su.id, nama: su.nama }, su.org, form.get('id'), setuju, form.get('alasan'));
  kabarTemplate(c.karyawan_id, setuju ? 'cicilan_lunas' : 'cicilan_ditolak', {
    urutan: c.urutan, periode: namaBulan(c.bulan), nominal: money(c.nominal), alasan: c.alasan,
    pinjaman_lunas: c.pinjamanLunas ? ' Seluruh pinjaman Anda kini LUNAS.' : '',
  });
  return sukses(jalurLokal(form.get('kembali'), '/pinjaman?tab=tim'), setuju ? `Cicilan ke-${c.urutan} disetujui — Lunas` : `Bukti cicilan ke-${c.urutan} ditolak`);
});
