import type { APIRoute } from 'astro';
import { readFileSync } from 'node:fs';
import { aksiPortal, sukses, karyawanSaatIni } from '../../../lib/portal';
import { simpanFoto, berkasFoto } from '../../../lib/akunStaff';

/** Foto profil karyawan yang sedang login (hanya miliknya sendiri). */
export const GET: APIRoute = ({ request }) => {
  const k = karyawanSaatIni(request);
  const f = k ? berkasFoto(k) : null;
  if (!f) return new Response('Tidak ada foto', { status: 404 });
  return new Response(readFileSync(f.path), { headers: { 'Content-Type': f.tipe, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' } });
};

/** Unggah / ganti foto profil (multipart). */
export const POST = aksiPortal('/profil', async ({ k, form }) => {
  const f = form.get('foto');
  await simpanFoto(k, f instanceof File ? f : null);
  return sukses('/profil', 'Foto profil diperbarui');
});
