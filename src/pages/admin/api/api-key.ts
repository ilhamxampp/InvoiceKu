import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { auditPlatform, wajibUbahData } from '../../../lib/platform';
import { buatKunci, cabutKunci, titipKunci } from '../../../lib/apiV1';

/**
 * Kelola API key /api/v1 (super admin utama & super admin; Owner ditolak).
 *   buat   kunci baru — nilai aslinya dititipkan sebentar di memori (bukan URL, bukan DB, bukan log)
 *          lalu ditampilkan SEKALI di /admin/api-key
 *   cabut  kunci langsung ditolak di permintaan berikutnya
 */
export const POST: APIRoute = aksiAdmin('/admin/api-key', ({ admin, form }) => {
  wajibUbahData(admin);
  const aksi = String(form.get('action') || '');
  if (aksi === 'cabut') {
    const k = cabutKunci(admin, String(form.get('id') || ''));
    auditPlatform(admin.id, 'api_key.cabut', k.organization_id, { nama: k.nama });
    return keHalaman('/admin/api-key', `API key "${k.nama}" dicabut — langsung tidak berlaku`);
  }
  if (aksi === 'buat') {
    const k = buatKunci(admin, { nama: form.get('nama'), orgId: form.get('org') });
    auditPlatform(admin.id, 'api_key.buat', String(form.get('org') || '') || null, { nama: k.nama });
    return keHalaman(`/admin/api-key?baru=${titipKunci(k.kunci, k.nama)}`);
  }
  throw new Error('Aksi tidak dikenal');
});
