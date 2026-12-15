import { aksiPortal, sukses } from '../../../lib/portal';
import { ubahProfilSaya } from '../../../lib/karyawan';

/**
 * Karyawan mengubah data DIRINYA. Hanya field yang diizinkan dibaca; email, jabatan, tanggal
 * mulai kerja, gaji, dan bonus yang ikut dikirim diabaikan.
 */
export const POST = aksiPortal('/profil', ({ k, form }) => {
  const t = (n: string) => String(form.get(n) || '');
  ubahProfilSaya(k, {
    namaLengkap: t('namaLengkap'), namaPanggilan: t('namaPanggilan'), noHp: t('noHp'), tanggalLahir: t('tanggalLahir'),
    npwpKtp: t('npwpKtp'), bankNama: t('bankNama'), bankNomor: t('bankNomor'),
  });
  return sukses('/profil', 'Data diri disimpan');
});
