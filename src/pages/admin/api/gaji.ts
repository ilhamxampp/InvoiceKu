import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { tandaiGaji, tandaiSemuaGaji, bulanSah } from '../../../lib/gajiBulanan';
import { db } from '../../../lib/sqlite';

/**
 * Gaji bulanan di portal platform: tandai dibayar / batal, tandai semua (tanpa nominal).
 * Semua akun dashboard admin (utama, super admin, Owner) — dicek di lib/gajiBulanan.ts.
 */
export const POST: APIRoute = aksiAdmin('/admin/gaji', ({ admin, form }) => {
  const aksi = String(form.get('action') || '');
  const tahun = String(form.get('tahun') || ''), bln = String(form.get('bln') || '');
  const mintaBulan = tahun && bln ? `${tahun}-${bln.padStart(2, '0')}` : String(form.get('bulan') || '');
  const org = String(form.get('org') || '');
  const kembali = (o: string, b: string) => `/admin/gaji?${new URLSearchParams({ ...(o ? { org: o } : {}), bulan: b })}`;

  if (aksi === 'dibayar' || aksi === 'batal') {
    const g = tandaiGaji(admin, form.get('id'), aksi === 'dibayar');
    return keHalaman(kembali(g.organization_id, g.bulan), aksi === 'dibayar' ? `Gaji ${g.nama} ditandai sudah dibayar` : `Tanda dibayar gaji ${g.nama} dibatalkan`);
  }
  // Nominal gaji tidak diatur dari portal platform: rincian & edit hanya di halaman gaji
  // perusahaan (Super admin perusahaan). Ditolak di server, bukan sekadar disembunyikan.
  if (aksi === 'ubah') {
    return new Response('Nominal gaji diubah lewat halaman gaji perusahaan, bukan dari portal platform', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  // Tombol Generate dihapus: gaji dibuat otomatis tiap tanggal 1 (lib/gajiOtomatis.ts).
  if (aksi === 'generate' || aksi === 'perbarui') {
    return new Response('Gaji bulanan dibuat otomatis setiap tanggal 1 pukul 00.05 waktu kantor — tidak ada generate manual', { status: 410, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  const bulan = bulanSah(mintaBulan);
  if (!db.prepare('SELECT 1 FROM organizations WHERE id=?').get(org)) throw new Error('Pilih perusahaan dulu');
  if (aksi === 'dibayar-semua') return keHalaman(kembali(org, bulan), `${tandaiSemuaGaji(admin, org, bulan)} gaji ditandai sudah dibayar`);
  throw new Error('Aksi tidak dikenal');
});
