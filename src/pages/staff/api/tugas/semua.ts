import { aksiPantau, sukses, jalurLokal } from '../../../../lib/portal';
import { simpanTugas, batalkanTugas, hapusTugas } from '../../../../lib/tugas';
import { getOrganization } from '../../../../lib/db';
import { db } from '../../../../lib/sqlite';
import { auditPlatform } from '../../../../lib/platform';

/**
 * Mode "Semua perusahaan": buat / ubah / batalkan / hapus tugas perusahaan mana pun, termasuk
 * tugas lintas perusahaan. HANYA super admin platform (mode pantau, aksiPantau); akun perusahaan
 * yang mengirim ke sini dialihkan ke login (sesinya bukan sesi pantau) dan tidak mengubah apa pun.
 */
export const POST = aksiPantau('/tugas?tab=semua', ({ sa, form }) => {
  const kembali = jalurLokal(form.get('kembali'), '/tugas?tab=semua');
  const org = String(form.get('org') || '');
  if (!getOrganization(org)) throw new Error('Pilih perusahaan dulu');
  const id = String(form.get('id') || '') || null;
  const aksi = String(form.get('action') || '');
  const aktor = { id: `platform:${sa.id}` };
  if (aksi === 'batal') return sukses(kembali, `Tugas "${batalkanTugas(aktor, org, id!, true).judul}" dibatalkan`);
  if (aksi === 'hapus') return sukses(kembali, `Tugas "${hapusTugas(aktor, org, id!, true).judul}" dihapus`);
  if (aksi !== 'simpan') throw new Error('Aksi tidak dikenal');
  // Karyawan dari perusahaan lain = otomatis tugas lintas perusahaan (form tanpa JavaScript juga).
  // "*semua" = tersedia untuk diambil karyawan SEMUA perusahaan = tugas lintas tanpa pemegang.
  const pilihan = String(form.get('karyawanId') || '').trim();
  const untukSemua = pilihan === '*semua';
  const karyawanId = untukSemua ? '' : pilihan;
  const orgKaryawan = karyawanId ? (db.prepare('SELECT organization_id FROM karyawan WHERE id=?').pluck().get(karyawanId) as string | undefined) : undefined;
  const lintas = untukSemua || form.getAll('lintas').includes('yes') || Boolean(orgKaryawan && orgKaryawan !== org);
  const t = simpanTugas(aktor, org, id, {
    judul: form.get('judul'), deskripsi: form.get('deskripsi'), prioritas: form.get('prioritas'), deadline: form.get('deadline'),
    divisiId: form.get('divisiId'), karyawanId, tiketId: form.has('tiketId') ? form.get('tiketId') : undefined,
  }, { platform: true, lintas });
  auditPlatform(sa.id, id ? 'tugas.ubah' : 'tugas.buat', org, { judul: t.judul, lintas });
  return sukses(kembali, `Tugas "${t.judul}" ${id ? 'diubah' : 'dibuat'}${lintas ? ' (lintas perusahaan)' : ''}`);
});
