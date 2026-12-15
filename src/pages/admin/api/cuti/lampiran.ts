import type { APIRoute } from 'astro';
import { readFileSync } from 'node:fs';
import { superAdminSaatIni } from '../../../../lib/adminAuth';
import { berkasLampiran, type Izin } from '../../../../lib/staff';
import { db } from '../../../../lib/sqlite';

/** Lampiran pengajuan cuti (mis. surat dokter) untuk akun portal platform. Tanpa sesi /admin → 403. */
export const GET: APIRoute = ({ request, url }) => {
  if (!superAdminSaatIni(request)) return new Response('Tidak berhak', { status: 403 });
  const iz = db.prepare('SELECT * FROM izin WHERE id=?').get(url.searchParams.get('id') || '') as Izin | undefined;
  const berkas = iz && berkasLampiran(iz);
  if (!iz || !berkas) return new Response('Tidak ditemukan', { status: 404 });
  const nama = (iz.lampiran_nama || 'lampiran').replace(/[^\w.\- ]+/g, '_');
  return new Response(readFileSync(berkas), {
    headers: {
      'Content-Type': iz.lampiran_tipe || 'application/octet-stream',
      'Content-Disposition': `inline; filename="${nama}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
