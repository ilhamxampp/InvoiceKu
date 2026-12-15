import { formatTanggal } from '../../../lib/waktu';
import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { auditPlatform } from '../../../lib/platform';
import { putuskanIzin, orgIzin, LABEL_JENIS_IZIN } from '../../../lib/staff';
import { pemutusPlatform } from '../../../lib/persetujuanCuti';
import { kabarTemplate, teksCatatan } from '../../../lib/akunStaff';
import { jalurLokal } from '../../../lib/portal';

/**
 * Akun portal platform: setujui / tolak pengajuan cuti karyawan perusahaan mana pun (pengelola lama).
 * Aturan sama dengan staff: bukan pengajuan sendiri, alasan wajib bila bentrok / menolak, catatan
 * koordinasi wajib untuk cuti luar biasa (lib/staff.ts putuskanIzin).
 */
export const POST: APIRoute = aksiAdmin('/admin/cuti', ({ admin, form }) => {
  const putusan = String(form.get('putusan') || '');
  if (putusan !== 'setujui' && putusan !== 'tolak') throw new Error('Pilih Setujui atau Tolak');
  const id = String(form.get('id') || '');
  const org = orgIzin(id);
  if (!org) throw new Error('Pengajuan tidak ditemukan');
  const iz = putuskanIzin(pemutusPlatform(admin), org, id, putusan === 'setujui', form.get('catatan'));
  const catatan = String(form.get('catatan') || '').trim();
  kabarTemplate(iz.karyawan_id, putusan === 'setujui' ? 'cuti_disetujui' : 'cuti_ditolak', {
    jenis: LABEL_JENIS_IZIN[iz.jenis]!.toLowerCase(),
    tanggal: `${formatTanggal(iz.mulai)}${iz.selesai !== iz.mulai ? ` s.d. ${formatTanggal(iz.selesai)}` : ''}`,
    catatan: teksCatatan(catatan),
  });
  auditPlatform(admin.id, `izin.${putusan}`, org, { karyawan: iz.nama_lengkap, mulai: iz.mulai, selesai: iz.selesai });
  return keHalaman(jalurLokal(form.get('kembali'), '/admin/cuti'), `Pengajuan ${iz.nama_lengkap} ${putusan === 'setujui' ? 'disetujui' : 'ditolak'}`);
});
