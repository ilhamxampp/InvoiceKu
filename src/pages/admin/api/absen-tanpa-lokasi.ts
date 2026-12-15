import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { auditPlatform } from '../../../lib/platform';
import { putuskanAbsenTanpaLokasi, orgPengajuanAbsen } from '../../../lib/staff';
import { jamZona } from '../../../lib/karyawan';
import { kabarPutusan } from '../../../lib/akunStaff';
import { formatTanggal } from '../../../lib/waktu';
import { jalurLokal } from '../../../lib/portal';

/** Dashboard admin: setujui / tolak absen tanpa lokasi karyawan perusahaan mana pun (sama dengan cuti). */
export const POST: APIRoute = aksiAdmin('/admin/cuti', ({ admin, form }) => {
  const putusan = String(form.get('putusan') || '');
  if (putusan !== 'setujui' && putusan !== 'tolak') throw new Error('Pilih Setujui atau Tolak');
  const id = String(form.get('id') || '');
  const org = orgPengajuanAbsen(id);
  if (!org) throw new Error('Pengajuan absen tidak ditemukan');
  const p = putuskanAbsenTanpaLokasi({ id: `platform:${admin.id}` }, org, id, putusan === 'setujui', form.get('catatan'));
  const catatan = String(form.get('catatan') || '').trim();
  kabarPutusan(p.karyawan_id, `Absen ${p.aksi} tanpa lokasi ${formatTanggal(p.tanggal)} pukul ${jamZona(p.waktu, p.zona)} ${putusan === 'setujui' ? 'DISETUJUI' : 'DITOLAK'}${catatan ? `. Catatan: ${catatan}` : ''}`);
  auditPlatform(admin.id, `absen_tanpa_lokasi.${putusan}`, org, { karyawan: p.nama_lengkap, aksi: p.aksi, tanggal: p.tanggal });
  return keHalaman(jalurLokal(form.get('kembali'), '/admin/cuti#absen-tanpa-lokasi'), `Absen ${p.aksi} ${p.nama_lengkap} ${putusan === 'setujui' ? 'disetujui' : 'ditolak'}`);
});
