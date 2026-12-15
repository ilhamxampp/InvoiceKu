import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../../../lib/adminAuth';
import { auditPlatform, wajibUbahData } from '../../../../../lib/platform';
import { hapusInvoicePermanen, hapusPelangganPermanen, getOrganization } from '../../../../../lib/db';
import { GalatKolom } from '../../../../../lib/formPintar';

/**
 * Hapus permanen satu invoice atau pelanggan sebuah perusahaan dari dashboard admin (semua
 * super admin). Memakai fungsi hapus permanen yang sama dengan aplikasi perusahaan, termasuk
 * konfirmasi nomor/nama yang diketik persis.
 */
export const POST: APIRoute = aksiAdmin((p) => `/admin/perusahaan/${p.id}`, ({ admin, form, params }) => {
  wajibUbahData(admin);
  const org = String(params.id);
  if (!getOrganization(org)) throw new Error('Perusahaan tidak ditemukan');
  const jenis = String(form.get('jenis') || '');
  const id = String(form.get('id') || '');
  const konfirmasi = String(form.get('konfirmasi') || '');
  const aktor = `platform:${admin.id}`;
  try {
    if (jenis === 'invoice') {
      const r = hapusInvoicePermanen({ invoiceId: id, organizationId: org, konfirmasiNomor: konfirmasi, actorId: aktor });
      auditPlatform(admin.id, 'invoice.hapus', org, { nomor: r.number });
      return keHalaman(`/admin/perusahaan/${org}#invoice`, `Invoice ${r.number} dihapus permanen`);
    }
    if (jenis === 'pelanggan') {
      const c = hapusPelangganPermanen({ customerId: id, organizationId: org, konfirmasiNama: konfirmasi, actorId: aktor });
      auditPlatform(admin.id, 'pelanggan.hapus', org, { nama: c.name });
      return keHalaman(`/admin/perusahaan/${org}#pelanggan`, `Pelanggan ${c.name} dihapus permanen`);
    }
  } catch (e) {
    // Salah ketik konfirmasi ditunjuk di kolomnya supaya form pintar menandainya.
    const pesan = e instanceof Error ? e.message : String(e);
    throw /tidak sama persis/.test(pesan) ? new GalatKolom('konfirmasi', pesan) : e;
  }
  throw new Error('Jenis data tidak dikenal');
});
