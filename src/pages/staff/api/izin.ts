import { formatTanggal } from '../../../lib/waktu';
import { aksiPortal, sukses, jalurLokal } from '../../../lib/portal';
import { ajukanIzin, labelPengajuan, LABEL_JENIS_IZIN } from '../../../lib/staff';
import { kabarPengajuanBaru } from '../../../lib/akunStaff';

/**
 * Karyawan mengajukan cuti (multipart). Semua kategori menunggu persetujuan; aturan kategori,
 * hubungan (kedukaan), batas lama, dan surat dokter diperiksa di lib/staff.ts ajukanIzin.
 */
export const POST = aksiPortal('/izin', async ({ k, form }) => {
  const berkas = form.get('lampiran');
  const iz = await ajukanIzin(k, {
    jenis: form.get('jenis'), mulai: form.get('mulai'), selesai: form.get('selesai'), alasan: form.get('alasan'),
    hubungan: form.get('hubungan'), induk: form.get('induk'),
  }, berkas instanceof File ? berkas : null);
  const jenis = LABEL_JENIS_IZIN[iz.jenis]!;
  const tanggal = `${formatTanggal(iz.mulai)}${iz.selesai !== iz.mulai ? ` s.d. ${formatTanggal(iz.selesai)}` : ''}`;
  kabarPengajuanBaru(k.organization_id, `Pengajuan ${labelPengajuan(iz).toLowerCase()} baru dari ${k.nama_lengkap}: ${tanggal} — ${iz.alasan}`);
  return sukses(jalurLokal(form.get('kembali'), '/izin'), `Pengajuan ${jenis.toLowerCase()} terkirim, menunggu persetujuan`);
});
