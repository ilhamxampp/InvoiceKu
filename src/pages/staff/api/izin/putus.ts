import type { APIRoute } from 'astro';
import { formatTanggal } from '../../../../lib/waktu';
import { sukses, jalurLokal } from '../../../../lib/portal';
import { currentSessionId } from '../../../../lib/auth';
import { jawabForm } from '../../../../lib/formPintar';
import { tambahParam } from '../../../../lib/http';
import { LABEL_JENIS_IZIN, orgIzin } from '../../../../lib/staff';
import { pemutusDariSesi, putusCuti } from '../../../../lib/persetujuanCuti';
import { kabarTemplate, teksCatatan } from '../../../../lib/akunStaff';

const tolak403 = (pesan: string) => new Response(pesan, { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
const galat = (path: string, pesan: string) =>
  new Response(null, { status: 303, headers: { Location: tambahParam(path, 'error', pesan) } });

/**
 * Menyetujui / menolak pengajuan cuti di staff.invoiceku.test. Pemutus: pengguna yang dipetakan di
 * penyetuju_cuti untuk perusahaan pengajuan itu, atau Super admin/Pemilik perusahaannya
 * (lib/persetujuanCuti.ts). Di luar cakupan → 403. Pengajuan sendiri tidak bisa diputus.
 */
export const POST: APIRoute = async ({ request }) => {
  const p = pemutusDariSesi(currentSessionId(request));
  if (!p) return tolak403('Anda tidak berwenang menyetujui cuti');
  const form = await request.formData().catch(() => new FormData());
  const id = String(form.get('id') || '');
  const org = orgIzin(id);
  if (!org || !p.orgs.includes(org)) return tolak403('Pengajuan ini di luar cakupan persetujuan Anda');
  const balik = jalurLokal(form.get('kembali'), '/persetujuan-cuti');
  return jawabForm(request, async () => {
    const putusan = String(form.get('putusan') || '');
    if (putusan !== 'setujui' && putusan !== 'tolak') throw new Error('Pilih Setujui atau Tolak');
    const iz = putusCuti(p, id, putusan === 'setujui', form.get('catatan'));
    kabarTemplate(iz.karyawan_id, putusan === 'setujui' ? 'cuti_disetujui' : 'cuti_ditolak', {
      jenis: LABEL_JENIS_IZIN[iz.jenis]!.toLowerCase(),
      tanggal: `${formatTanggal(iz.mulai)}${iz.selesai !== iz.mulai ? ` s.d. ${formatTanggal(iz.selesai)}` : ''}`,
      catatan: teksCatatan(String(form.get('catatan') || '')),
    });
    return sukses(balik, `Pengajuan ${iz.nama_lengkap} ${putusan === 'setujui' ? 'disetujui' : 'ditolak'}`);
  }, (e) => galat(balik, e instanceof Error ? e.message : String(e)));
};
