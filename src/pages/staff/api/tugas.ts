import { aksiPortal, sukses } from '../../../lib/portal';
import { ambilTugas, laporProgres, lepasTugas } from '../../../lib/tugas';

/** Karyawan: ambil tugas tersedia, lapor progres (100 % = selesai), atau lepas tugasnya. */
export const POST = aksiPortal('/tugas', ({ k, form }) => {
  const id = String(form.get('id') || '');
  const aksi = String(form.get('action') || '');
  if (aksi === 'ambil') {
    const t = ambilTugas(k, id);
    return sukses('/tugas', `Tugas "${t.judul}" Anda ambil`);
  }
  if (aksi === 'progres') {
    const t = laporProgres(k, id, form.get('progres'), form.get('catatan'));
    return sukses('/tugas', t.selesai ? `Tugas "${t.judul}" selesai` : `Progres "${t.judul}" ${t.progres}% disimpan`);
  }
  if (aksi === 'lepas') {
    const t = lepasTugas(k, id);
    return sukses('/tugas', `Tugas "${t.judul}" dilepas`);
  }
  throw new Error('Aksi tidak dikenal');
});
