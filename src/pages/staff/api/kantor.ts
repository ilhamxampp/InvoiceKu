import { aksiSuper, sukses } from '../../../lib/portal';
import { tambahKantor, ubahKantor, hapusKantor } from '../../../lib/staff';
import { LABEL_ZONA } from '../../../lib/karyawan';

const isian = (form: FormData) => ({ nama: form.get('nama'), lat: form.get('lat'), lng: form.get('lng'), koordinat: form.get('koordinat'), radius: form.get('radius'), zona: form.get('zona') });

/** Superuser menambah / mengubah / menghapus lokasi kantor perusahaannya (dasar label nama kantor / Lapangan). */
export const POST = aksiSuper('/absen?tab=tim#kantor', ({ su, form }) => {
  if (String(form.get('action') || '') === 'hapus') {
    const k = hapusKantor({ id: su.id }, su.org, String(form.get('id') || ''));
    return sukses('/absen?tab=tim#kantor', `Lokasi ${k.nama} dihapus`);
  }
  if (String(form.get('action') || '') === 'ubah') {
    const k = ubahKantor({ id: su.id }, su.org, String(form.get('id') || ''), isian(form));
    return sukses('/absen?tab=tim#kantor', `${k.nama} diperbarui (${k.lat}, ${k.lng}, radius ${k.radius} m, ${LABEL_ZONA[k.zona]})`);
  }
  const k = tambahKantor({ id: su.id }, su.org, isian(form));
  return sukses('/absen?tab=tim#kantor', `${k.nama} ditambahkan (${k.lat}, ${k.lng}, radius ${k.radius} m, ${LABEL_ZONA[k.zona]})${k.dilengkapi ? ` · lokasi ${k.dilengkapi} absen sebelumnya dihitung ulang` : ''}`);
});
