import type { APIRoute } from 'astro';
import { readFileSync } from 'node:fs';
import { penggunaPortal, superAdminPortal } from '../../../../lib/portal';
import { getIzin, berkasLampiran, type Izin } from '../../../../lib/staff';
import { db } from '../../../../lib/sqlite';
import { currentSessionId } from '../../../../lib/auth';
import { pemutusDariSesi } from '../../../../lib/persetujuanCuti';

/**
 * Lampiran pengajuan cuti (mis. surat dokter). Boleh dibuka oleh: karyawan pemiliknya, superuser
 * perusahaannya, penyetuju cuti yang cakupannya meliputi perusahaan itu, atau akun portal platform. Selain itu 404 (tidak membocorkan bahwa pengajuannya ada).
 */
const orgDari = (id: string) => (db.prepare('SELECT organization_id FROM izin WHERE id=?').get(id) as { organization_id: string } | undefined)?.organization_id;

export const GET: APIRoute = ({ request, url }) => {
  const id = url.searchParams.get('id') || '';
  const tolak = () => new Response('Tidak ditemukan', { status: 404 });
  let iz: Izin | undefined;
  if (superAdminPortal(request)) {
    iz = db.prepare('SELECT * FROM izin WHERE id=?').get(id) as Izin | undefined;
  } else {
    const p = penggunaPortal(request);
    const penyetuju = pemutusDariSesi(currentSessionId(request));
    if (!p && !penyetuju) return tolak();
    if (penyetuju) { const org = orgDari(id); if (org && penyetuju.orgs.includes(org)) iz = getIzin(id, org); }
    if (!iz && p?.su) iz = getIzin(id, p.su.org);
    if (!iz && p?.k) { const milik = getIzin(id, p.k.organization_id); if (milik?.karyawan_id === p.k.id) iz = milik; }
  }
  const berkas = iz && berkasLampiran(iz);
  if (!iz || !berkas) return tolak();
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
