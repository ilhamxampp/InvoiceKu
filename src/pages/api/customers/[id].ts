import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { setCustomerType, setCustomerNpwp, hapusPelangganPermanen, updateCustomer } from '../../../lib/db';
import { customerSchema } from '../../../lib/validate';
import { wajib } from '../../../lib/akses';

/**
 * Perubahan pada satu pelanggan: ubah data (nama, email, telepon, …), jenis penerima, NPWP,
 * dan hapus permanen (khusus admin master dan admin, lihat akses.ts).
 *
 * Dipisahkan dari `POST /api/customers` yang membuat baris baru supaya id dari URL selalu
 * lewat penyaringan organisasi di lapisan data.
 */
export const POST: APIRoute = formHandler(
  (_request, params) => `/customers/${params.id}`,
  ({ user, form, params }) => {
    const id = String(params.id || '');
    const action = String(form.get('action') || '');

    if (action === 'hapus-permanen') {
      wajib(user, 'pelanggan.hapus');
      const pelanggan = hapusPelangganPermanen({
        customerId: id,
        organizationId: user.organization_id,
        konfirmasiNama: String(form.get('konfirmasi') || ''),
        actorId: user.id,
      });
      const arsip = pelanggan.invoiceArsipDihapus.length + pelanggan.penawaranDihapus.length + pelanggan.kwitansiDihapus.length;
      return ok('/customers', `Pelanggan ${pelanggan.name} dihapus permanen${arsip ? ` beserta ${arsip} dokumen lamanya (Arsip/dikonversi)` : ''}`);
    }

    if (action === 'ubah') {
      const input = customerSchema.parse(Object.fromEntries(form));
      const pelanggan = updateCustomer(id, user.organization_id, input, user.id);
      return ok(`/customers/${id}`, `Data ${pelanggan.name} disimpan`);
    }

    if (action === 'npwp') {
      const pelanggan = setCustomerNpwp(id, user.organization_id, String(form.get('npwp') || ''), user.id);
      return ok(`/customers/${id}`, `NPWP ${pelanggan.name} disimpan`);
    }

    if (action !== 'jenis') throw new Error('Aksi tidak dikenal');
    const type = String(form.get('type') || '') === 'person' ? 'person' : 'company';
    const pelanggan = setCustomerType(id, user.organization_id, type, user.id);
    return ok(`/customers/${id}`, `${pelanggan.name} ditandai sebagai ${type === 'person' ? 'perorangan' : 'perusahaan'}`);
  }
);
