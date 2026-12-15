import type { APIRoute } from 'astro';
import { getCicilan, responBukti } from '../../../../lib/cicilan';

/** Bukti transfer cicilan untuk akun dashboard admin (semua perusahaan). Tanpa sesi admin → 404. */
export const GET: APIRoute = ({ locals, url }) => {
  if (!(locals as any).superAdmin) return new Response('Tidak ada bukti', { status: 404 });
  return responBukti(getCicilan(String(url.searchParams.get('id') || '')));
};
