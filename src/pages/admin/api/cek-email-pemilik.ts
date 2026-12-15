import type { APIRoute } from 'astro';
import { superAdminSaatIni } from '../../../lib/adminAuth';
import { db } from '../../../lib/sqlite';

/** Cek email akun pemilik saat diketik (form Tambah perusahaan / Tambah akun pemilik). */
export const GET: APIRoute = ({ request, url }) => {
  if (!superAdminSaatIni(request)) return Response.json({ error: 'Tidak berhak' }, { status: 403 });
  const email = String(url.searchParams.get('email') || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return Response.json({ status: 'tidak-valid', pesan: 'Email tidak valid' });
  if (db.prepare('SELECT 1 FROM users WHERE lower(email)=?').get(email)) return Response.json({ status: 'terdaftar', pesan: 'Email sudah terdaftar — pakai email lain' });
  return Response.json({ status: 'tersedia', pesan: 'Email tersedia' });
};
