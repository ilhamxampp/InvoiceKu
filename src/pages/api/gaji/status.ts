import type { APIRoute } from 'astro';
import { currentUser } from '../../../lib/auth';
import { boleh, AksesDitolak } from '../../../lib/akses';
import { audit } from '../../../lib/db';
import { ubahStatusGaji, tandaiSemuaDibayar, BULAN_POLA } from '../../../lib/gajiBulanan';
import { jalurLokal } from '../../../lib/portal';
import { namaBulan } from '../../../lib/periode';

const tolak = (pesan: string) => new Response(pesan, { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
const ke = (path: string, jenis: 'success' | 'error', pesan: string) =>
  new Response(null, { status: 303, headers: { Location: `${path}${path.includes('?') ? '&' : '?'}${jenis}=${encodeURIComponent(pesan)}` } });

/**
 * Ubah status bayar gaji dari halaman gaji PERUSAHAAN (invoiceku.test/karyawan/gaji).
 *   action=ubah  id, status=dibayar|belum   satu baris, dua arah
 *   action=semua bulan=YYYY-MM              tandai semua baris belum dibayar → dibayar
 * Hak: Super admin perusahaan, Pemilik, Admin (izin 'gaji.status'); selain itu 403. Hanya baris
 * perusahaan yang sedang aktif pada sesi — baris perusahaan lain 403, termasuk lewat panggilan langsung.
 */
export const POST: APIRoute = async ({ request }) => {
  const user = currentUser(request);
  if (!user) return tolak('Sesi berakhir, silakan masuk lagi');
  if (!boleh(user, 'gaji.status')) return tolak('Anda tidak berhak mengubah status bayar gaji');
  const form = await request.formData().catch(() => new FormData());
  const org = user.organization_id as string;
  const kembali = jalurLokal(form.get('kembali'), '/karyawan/gaji');
  const pengubah = { jenis: 'pengguna' as const, id: user.id as string, nama: (user.name as string) || null };
  try {
    const aksi = String(form.get('action') || '');
    if (aksi === 'ubah') {
      const status = String(form.get('status') || '');
      if (status !== 'dibayar' && status !== 'belum') throw new Error('Status tidak dikenal');
      const g = ubahStatusGaji(pengubah, form.get('id'), status === 'dibayar', org);
      if (g.berubah) audit(org, 'gaji_bulanan', String(form.get('id')), status === 'dibayar' ? 'status_dibayar' : 'status_belum', { nama: g.nama, bulan: g.bulan }, user.id);
      return ke(kembali, 'success', g.berubah ? `Gaji ${g.nama} ${namaBulan(g.bulan)} ditandai ${status === 'dibayar' ? 'sudah dibayar' : 'belum dibayar'}` : 'Status tidak berubah');
    }
    if (aksi === 'semua') {
      const bulan = String(form.get('bulan') || '');
      if (!BULAN_POLA.test(bulan)) throw new Error('Periode tidak valid');
      const n = tandaiSemuaDibayar(pengubah, org, bulan);
      audit(org, 'gaji_bulanan', bulan, 'status_dibayar_semua', { bulan, jumlah: n }, user.id);
      return ke(kembali, 'success', `${n} gaji ${namaBulan(bulan)} ditandai sudah dibayar`);
    }
    throw new Error('Aksi tidak dikenal');
  } catch (e) {
    if (e instanceof AksesDitolak) return tolak(e.message);
    return ke(kembali, 'error', e instanceof Error ? e.message : String(e));
  }
};
