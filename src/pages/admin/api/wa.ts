import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { wajibSiaran, simpanTemplate, hapusTemplate, mulaiSiaran, kirimTes } from '../../../lib/siaranWa';

/** Pesan WhatsApp massal: kelola template & kirim. Hanya super admin utama & Owner. */
export const POST: APIRoute = aksiAdmin('/admin/wa', async ({ admin, form }) => {
  wajibSiaran(admin);
  const aksi = String(form.get('action') || '');
  if (aksi === 'template-simpan') {
    const nama = simpanTemplate(admin, form.get('id') || null, form.get('nama'), form.get('isi'));
    return keHalaman('/admin/wa#template', `Template "${nama}" disimpan`);
  }
  if (aksi === 'template-hapus') return keHalaman('/admin/wa#template', `Template "${hapusTemplate(admin, form.get('id'))}" dihapus`);
  if (aksi === 'tes') {
    const r = await kirimTes(admin, { org: form.get('org'), isi: form.get('isi'), nomor: form.get('nomor'), template: form.get('template') });
    if (!r.ok) throw new Error(`Tes ke ${r.nomor} gagal (${r.lewat}): ${r.pesan}`);
    return keHalaman(`/admin/wa?siaran=${r.id}#riwayat`, r.terkirim ? `Pesan tes terkirim ke ${r.nomor} lewat ${r.lewat}. Cek WhatsApp di nomor itu.` : `Tes ke ${r.nomor}: ${r.pesan}`);
  }
  if (aksi === 'kirim') {
    const r = mulaiSiaran(admin, { org: form.get('org'), isi: form.get('isi'), template: form.get('template') });
    const dilewati = r.tanpaHp ? ` ${r.tanpaHp} karyawan dilewati karena belum punya No. HP.` : '';
    return keHalaman(`/admin/wa?siaran=${r.id}#riwayat`, `Pesan sedang dikirim ke ${r.total - r.tanpaHp} karyawan (${r.sasaran}).${dilewati} Hasilnya ada di Riwayat.`);
  }
  throw new Error('Aksi tidak dikenal');
});
