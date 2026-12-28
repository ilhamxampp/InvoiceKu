import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { auditPlatform, wajibUbahData } from '../../../lib/platform';
import { buatKunci, cabutKunci, titipKunci } from '../../../lib/apiV1';
import { batasCakupan } from '../../../lib/peranPlatform';
import { db } from '../../../lib/sqlite';

/**
 * Kelola API key /api/v1 (super admin utama & super admin; Owner ditolak).
 *   buat   kunci baru — nilai aslinya dititipkan sebentar di memori (bukan URL, bukan DB, bukan log)
 *          lalu ditampilkan SEKALI di /admin/api-key
 *   cabut  kunci langsung ditolak di permintaan berikutnya
 * v52: akun ber-cakupan (Pengelola API) hanya untuk perusahaan dalam cakupannya — dicek di lib/apiV1.
 * Jejak (platform_audit): siapa, kapan, nama kunci, cakupannya. Nilai kunci tidak pernah dicatat.
 */
const namaOrg = (id: string | null) => (id ? (db.prepare('SELECT name FROM organizations WHERE id=?').pluck().get(id) as string | undefined) ?? id : 'Semua perusahaan');

export const POST: APIRoute = aksiAdmin('/admin/api-key', ({ admin, form }) => {
  if (!batasCakupan(admin)) wajibUbahData(admin);
  const aksi = String(form.get('action') || '');
  if (aksi === 'cabut') {
    const k = cabutKunci(admin, String(form.get('id') || ''));
    auditPlatform(admin.id, 'api_key.cabut', k.organization_id, { nama: k.nama, cakupan: namaOrg(k.organization_id) });
    return keHalaman('/admin/api-key', `API key "${k.nama}" dicabut — langsung tidak berlaku`);
  }
  if (aksi === 'buat') {
    const k = buatKunci(admin, { nama: form.get('nama'), orgId: form.get('org') });
    const org = String(form.get('org') || '') || null;
    auditPlatform(admin.id, 'api_key.buat', org, { nama: k.nama, cakupan: namaOrg(org) });
    return keHalaman(`/admin/api-key?baru=${titipKunci(k.kunci, k.nama)}`);
  }
  throw new Error('Aksi tidak dikenal');
});
