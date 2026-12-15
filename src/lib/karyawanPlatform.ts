import './env';
import { aktorKaryawanPlatform, auditPlatform, wajibUbahData, type SuperAdmin } from './platform';
import {
  tambahKaryawan, ubahKaryawan, setKaryawanAktif, isiKaryawan, getKaryawanLintas, hapusKaryawan,
  simpanAbsensiAdmin, hapusAbsensiAdmin,
} from './karyawan';

/**
 * Aksi karyawan & absensi oleh SUPER ADMIN UTAMA, dipakai bersama oleh portal /admin dan
 * mode pantau di staff.invoiceku.test — aturan & jejak audit di satu tempat.
 * Berlaku untuk SEMUA super admin (utama, Owner, super admin); aktorKaryawanPlatform memeriksa
 * sesi aktif, pemanggil memastikan ada super admin.
 */

/**
 * Portal platform (/admin) tidak mengatur data RAHASIA karyawan: rekening, gaji pokok, tunjangan,
 * dan bonus absensi. Dengan `tanpaRahasia`, isian itu dari form DIABAIKAN di server — karyawan baru
 * mulai kosong, karyawan lama mempertahankan nilai tersimpan — apa pun yang dikirim peramban.
 * Mode pantau di staff.invoiceku.test memanggil tanpa opsi ini (perilaku lama).
 */
type OpsiPlatform = { tanpaRahasia?: boolean };

export function tambahOlehPlatform(admin: SuperAdmin, form: FormData, opsi: OpsiPlatform = {}) {
  const aktor = aktorKaryawanPlatform(admin, String(form.get('org') || ''));
  const isian = isiKaryawan(form);
  if (opsi.tanpaRahasia) Object.assign(isian, { bankNama: '', bankNomor: '', gaji: '', tunjangan: undefined, bonusAbsensi: '' });
  // Form singkat Owner (email, sandi, jabatan): nama sementara dari email, dilengkapi karyawan sendiri.
  if (!isian.namaLengkap.trim()) {
    const depan = String(isian.email || '').split('@')[0]!.replace(/[._-]+/g, ' ').trim();
    isian.namaLengkap = depan ? depan.replace(/\b\w/g, (h) => h.toUpperCase()) : 'Karyawan baru';
  }
  const { karyawan, tertaut, sandi } = tambahKaryawan(aktor, isian);
  auditPlatform(admin.id, 'karyawan.tambah', aktor.organization_id, { nama: aktor.namaPerusahaan, email: karyawan.email });
  return {
    karyawan, sandi, org: aktor.organization_id,
    pesan: `${karyawan.nama_lengkap} ditambahkan ke ${aktor.namaPerusahaan}${tertaut ? ' (akun yang sudah ada ditautkan)' : ''}`,
  };
}

/** Hapus permanen (lihat hapusKaryawan); `konfirmasi` = nama lengkap karyawan. */
export function hapusOlehPlatform(admin: SuperAdmin, id: string, konfirmasi: string) {
  wajibUbahData(admin);
  const k = getKaryawanLintas(id);
  if (!k) throw new Error('Karyawan tidak ditemukan');
  const aktor = aktorKaryawanPlatform(admin, k.organization_id);
  const r = hapusKaryawan(aktor, id, konfirmasi);
  auditPlatform(admin.id, 'karyawan.hapus', k.organization_id, { nama: k.nama_perusahaan, email: k.email, absensi: r.absensi, akunDihapus: r.akunDihapus });
  return {
    org: k.organization_id,
    pesan: `${k.nama_lengkap} dihapus beserta ${r.absensi} catatan absensi${r.akunDihapus ? '' : ' (akun invoiceku.test-nya tetap ada)'}`,
  };
}

/**
 * action = ubah (bawaan) | nonaktifkan | aktifkan.
 * Ubah data karyawan: semua akun dashboard admin (super admin utama, super admin, Owner).
 * Nonaktifkan / aktifkan: juga Owner. Hapus permanen: bukan Owner.
 */
export function ubahOlehPlatform(admin: SuperAdmin, id: string, form: FormData, opsi: OpsiPlatform = {}) {
  if (!admin) throw new Error('Sesi berakhir, silakan masuk lagi');
  const k = getKaryawanLintas(id);
  if (!k) throw new Error('Karyawan tidak ditemukan');
  const aktor = aktorKaryawanPlatform(admin, k.organization_id);
  const aksi = String(form.get('action') || 'ubah');
  if (aksi === 'nonaktifkan' || aksi === 'aktifkan') {
    setKaryawanAktif(aktor, id, aksi === 'aktifkan');
    auditPlatform(admin.id, `karyawan.${aksi}`, k.organization_id, { nama: k.nama_perusahaan, email: k.email });
    return { pesan: aksi === 'aktifkan' ? `${k.nama_lengkap} diaktifkan kembali` : `${k.nama_lengkap} dinonaktifkan` };
  }
  if (aksi !== 'ubah') throw new Error('Aksi tidak dikenal');
  const isian = isiKaryawan(form);
  if (opsi.tanpaRahasia) {
    // Nilai tersimpan dipakai ulang persis — tidak ada yang berubah dan tidak ada yang dikirim ke /admin.
    Object.assign(isian, {
      bankNama: k.bank_nama || '', bankNomor: k.bank_nomor || '', gaji: String(k.gaji || 0),
      tunjangan: String(k.tunjangan || 0), bonusAbsensi: String(k.bonus_absensi || 0),
    });
  }
  const baru = ubahKaryawan(aktor, id, isian, { oleh: admin.id, nama: admin.name, sumber: 'admin' });
  auditPlatform(admin.id, 'karyawan.ubah', k.organization_id, { nama: k.nama_perusahaan, email: baru.email });
  return { pesan: `Data ${baru.nama_lengkap} disimpan` };
}

/** action = simpan (bawaan) | hapus, untuk satu tanggal. */
export function absensiOlehPlatform(admin: SuperAdmin, id: string, form: FormData) {
  wajibUbahData(admin);
  const k = getKaryawanLintas(id);
  if (!k) throw new Error('Karyawan tidak ditemukan');
  const aktor = aktorKaryawanPlatform(admin, k.organization_id);
  const t = (n: string) => String(form.get(n) || '');
  const tanggal = t('tanggal');
  if (t('action') === 'hapus') {
    hapusAbsensiAdmin(aktor, id, tanggal);
    auditPlatform(admin.id, 'absensi.hapus', k.organization_id, { nama: k.nama_perusahaan, email: k.email, tanggal });
    return { tanggal, pesan: `Absensi ${k.nama_lengkap} ${tanggal} dihapus` };
  }
  simpanAbsensiAdmin(aktor, id, { tanggal, masuk: t('masuk'), pulang: t('pulang'), catatan: t('catatan') });
  auditPlatform(admin.id, 'absensi.simpan', k.organization_id, { nama: k.nama_perusahaan, email: k.email, tanggal });
  return { tanggal, pesan: `Absensi ${k.nama_lengkap} ${tanggal} disimpan` };
}
