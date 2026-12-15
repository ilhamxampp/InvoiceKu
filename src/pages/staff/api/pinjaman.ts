import { aksiPortal, sukses } from '../../../lib/portal';
import { ajukanPinjaman, batalkanPinjaman, LABEL_JENIS_PINJAMAN } from '../../../lib/pinjaman';
import { cekPin, kabarPengajuanBaru } from '../../../lib/akunStaff';
import { money } from '../../../lib/format';

/** Karyawan: ajukan pinjaman/kasbon (wajib PIN) atau batalkan pengajuan yang belum diputus. */
export const POST = aksiPortal('/pinjaman', ({ k, form }) => {
  const aksi = String(form.get('action') || '');
  if (aksi === 'batal') {
    batalkanPinjaman(k, String(form.get('id') || ''));
    return sukses('/pinjaman', 'Pengajuan dibatalkan');
  }
  if (aksi !== 'ajukan') throw new Error('Aksi tidak dikenal');
  cekPin(k, form.get('pin'));
  const p = ajukanPinjaman(k, { jenis: form.get('jenis'), nominal: form.get('nominal'), tenor: form.get('tenor'), keterangan: form.get('keterangan') });
  kabarPengajuanBaru(k.organization_id, `Pengajuan ${LABEL_JENIS_PINJAMAN[p.jenis]!.toLowerCase()} baru dari ${k.nama_lengkap}: ${money(p.nominal)}${p.jenis === 'pinjaman' ? `, ${p.tenor_bulan} bulan` : ''} — ${p.keterangan}`);
  return sukses('/pinjaman', `Pengajuan ${LABEL_JENIS_PINJAMAN[p.jenis]!.toLowerCase()} ${money(p.nominal)} terkirim, menunggu persetujuan`);
});
