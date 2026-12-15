import type { APIRoute } from 'astro';
import { readFileSync } from 'node:fs';
import { superAdminSaatIni } from '../../../../../lib/adminAuth';
import { berkasFoto } from '../../../../../lib/akunStaff';
import { getKaryawanLintas } from '../../../../../lib/karyawan';

/** Foto profil karyawan untuk halaman data diri di dashboard admin. */
export const GET: APIRoute = ({ request, params }) => {
  const k = superAdminSaatIni(request) ? getKaryawanLintas(String(params.id)) : null;
  const f = k ? berkasFoto(k) : null;
  if (!f) return new Response('Tidak ada foto', { status: 404 });
  return new Response(readFileSync(f.path), { headers: { 'Content-Type': f.tipe, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
};
