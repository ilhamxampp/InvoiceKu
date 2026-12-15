import { aksiSuper, sukses, jalurLokal } from '../../../../lib/portal';
import { putuskanAbsenTanpaLokasi } from '../../../../lib/staff';
import { jamZona } from '../../../../lib/karyawan';
import { kabarPutusan } from '../../../../lib/akunStaff';
import { formatTanggal } from '../../../../lib/waktu';

/** Superuser menyetujui / menolak absen tanpa lokasi karyawan perusahaannya. */
export const POST = aksiSuper('/absen?tab=tim#absen-tanpa-lokasi', ({ su, form }) => {
  const putusan = String(form.get('putusan') || '');
  if (putusan !== 'setujui' && putusan !== 'tolak') throw new Error('Pilih Setujui atau Tolak');
  const p = putuskanAbsenTanpaLokasi({ id: su.id }, su.org, String(form.get('id') || ''), putusan === 'setujui', form.get('catatan'));
  const catatan = String(form.get('catatan') || '').trim();
  kabarPutusan(p.karyawan_id, `Absen ${p.aksi} tanpa lokasi ${formatTanggal(p.tanggal)} pukul ${jamZona(p.waktu, p.zona)} ${putusan === 'setujui' ? 'DISETUJUI' : 'DITOLAK'}${catatan ? `. Catatan: ${catatan}` : ''}`);
  return sukses(jalurLokal(form.get('kembali'), '/absen?tab=tim#absen-tanpa-lokasi'), `Absen ${p.aksi} ${p.nama_lengkap} ${putusan === 'setujui' ? 'disetujui' : 'ditolak'}`);
});
