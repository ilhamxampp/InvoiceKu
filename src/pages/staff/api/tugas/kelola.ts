import { aksiPengelolaTugas, sukses, jalurLokal } from '../../../../lib/portal';
import { simpanTugas, batalkanTugas, hapusTugas } from '../../../../lib/tugas';

/** Superuser & karyawan selain Teknisi: buat / ubah / batalkan / hapus tugas di perusahaannya. Teknisi → 403. */
export const POST = aksiPengelolaTugas('/tugas?tab=kelola', ({ pt: su, form }) => {
  const kembali = jalurLokal(form.get('kembali'), '/tugas?tab=kelola');
  const id = String(form.get('id') || '') || null;
  const aksi = String(form.get('action') || '');
  if (aksi === 'batal') return sukses(kembali, `Tugas "${batalkanTugas({ id: su.id }, su.org, id!).judul}" dibatalkan`);
  if (aksi === 'hapus') return sukses(kembali, `Tugas "${hapusTugas({ id: su.id }, su.org, id!).judul}" dihapus`);
  if (aksi !== 'simpan') throw new Error('Aksi tidak dikenal');
  const t = simpanTugas({ id: su.id }, su.org, id, {
    judul: form.get('judul'), deskripsi: form.get('deskripsi'), prioritas: form.get('prioritas'), deadline: form.get('deadline'),
    divisiId: form.get('divisiId'), karyawanId: form.get('karyawanId'), tiketId: form.has('tiketId') ? form.get('tiketId') : undefined,
  });
  return sukses(kembali, `Tugas "${t.judul}" ${id ? 'diubah' : 'dibuat'}`);
});
