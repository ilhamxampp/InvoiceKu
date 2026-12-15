import { aksiPengelolaTugas, sukses, jalurLokal } from '../../../lib/portal';
import { simpanTiket, ubahStatusTiket, LABEL_STATUS_TIKET } from '../../../lib/tiket';

/** Superuser & karyawan selain Teknisi: buat / ubah tiket, atau ubah statusnya — selalu di perusahaannya sendiri. Teknisi → 403. */
export const POST = aksiPengelolaTugas('/tiket', ({ pt: su, form }) => {
  const id = String(form.get('id') || '') || null;
  const aksi = String(form.get('action') || '');
  if (aksi === 'status') {
    const t = ubahStatusTiket({ id: su.id }, su.org, id!, form.get('status'));
    return sukses(jalurLokal(form.get('kembali'), `/tiket/${t.id}`), `Tiket ${t.nomor} kini ${LABEL_STATUS_TIKET[t.status]!.toLowerCase()}`);
  }
  if (aksi !== 'simpan') throw new Error('Aksi tidak dikenal');
  const t = simpanTiket({ id: su.id, nama: su.nama }, su.org, id, {
    judul: form.get('judul'), customerId: form.get('customerId'), deskripsi: form.get('deskripsi'), prioritas: form.get('prioritas'),
  });
  return sukses(`/tiket/${t.id}`, `Tiket ${t.nomor} ${id ? 'diubah' : 'dibuat'}`);
});
