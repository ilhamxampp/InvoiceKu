import { aksiSuper, sukses, jalurLokal } from '../../../../lib/portal';
import { putuskanPinjaman, LABEL_STATUS_PINJAMAN } from '../../../../lib/pinjaman';
import { LABEL_METODE } from '../../../../lib/cicilan';
import { kabarTemplate, teksCatatan } from '../../../../lib/akunStaff';
import { money } from '../../../../lib/format';

/** Superuser: setujui (dengan metode bayar) / tolak, ubah metode bayar, buat jadwal cicilan, atau tandai lunas. */
export const POST = aksiSuper('/pinjaman?tab=tim', ({ su, form }) => {
  const aksi = String(form.get('aksi') || '');
  const p = putuskanPinjaman({ id: su.id, nama: su.nama }, su.org, String(form.get('id') || ''), aksi, form.get('catatan'), form.get('metode'));
  const metode = LABEL_METODE[p.metode_bayar] || LABEL_METODE.potong_gaji!;
  const catatan = String(form.get('catatan') || '').trim();
  if (aksi === 'setujui' || aksi === 'tolak') kabarTemplate(p.karyawan_id, p.status === 'disetujui' ? 'pinjaman_disetujui' : 'pinjaman_ditolak', {
    jenis: p.jenis, nominal: money(p.nominal), tenor: p.jenis === 'kasbon' ? '1 kali bayar' : `${p.tenor_bulan} bulan`, metode: metode.toLowerCase(), catatan: teksCatatan(catatan),
  });
  const pesan = aksi === 'buat-cicilan' ? `Jadwal cicilan pinjaman ${p.nama_lengkap} dibuat`
    : aksi === 'metode' ? `Metode bayar pinjaman ${p.nama_lengkap}: ${metode}`
    : `Pinjaman ${p.nama_lengkap} ${LABEL_STATUS_PINJAMAN[p.status]!.toLowerCase()}`;
  return sukses(jalurLokal(form.get('kembali'), '/pinjaman?tab=tim'), pesan);
});
