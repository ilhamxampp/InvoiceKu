import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../../lib/adminAuth';
import { setPerusahaanAktif, hapusPerusahaanPermanen, tambahAdminPerusahaan, tambahPemilikPerusahaan, isianPemilikDariForm, ubahPeranOlehPlatform } from '../../../../lib/platform';
import { LABEL_PERAN } from '../../../../lib/akses';
import { buatSecretMootaBaru } from '../../../../lib/integrasi';
import { wajibUtama, auditPlatform } from '../../../../lib/platform';
import { getOrganization } from '../../../../lib/db';
import { db } from '../../../../lib/sqlite';

/**
 * Mengaktifkan / menonaktifkan (data tetap), MENGHAPUS PERMANEN perusahaan (konfirmasi nama
 * diketik persis, salinan database disimpan dulu), atau menambah akun Admin master.
 * Semuanya untuk super admin utama & super admin — bukan Owner (diperiksa di platform.ts).
 */
export const POST: APIRoute = aksiAdmin((p) => `/admin/perusahaan/${p.id}`, async ({ admin, form, params }) => {
  const aksi = String(form.get('action') || '');
  if (aksi === 'tambah-pemilik') {
    const { org, akun } = tambahPemilikPerusahaan(admin, String(params.id), isianPemilikDariForm(form));
    return keHalaman(`/admin/perusahaan/${org.id}?baru=1`, `Akun pemilik ${akun.email} dan data karyawannya dibuat. Kirim info loginnya ke WhatsApp lewat tombol di bawah.`);
  }
  if (aksi === 'moota-secret') {
    // Integrasi hanya super admin utama. Secret dibuat di server; ditampilkan SEKALI di halaman detail.
    wajibUtama(admin);
    const { org } = buatSecretMootaBaru(String(params.id), admin.id, `platform:${admin.id}`);
    auditPlatform(admin.id, 'integrasi.moota_secret', org.id, { nama: org.name });
    return keHalaman(`/admin/perusahaan/${org.id}?moota=baru`, 'Secret Moota baru dibuat — salin sekarang, setelah halaman ini ditinggalkan secret tidak ditampilkan lagi');
  }
  if (aksi === 'ubah-peran') {
    const r = ubahPeranOlehPlatform(admin, String(params.id), form.get('userId'), form.get('peran'));
    return keHalaman(`/admin/perusahaan/${r.org.id}`, r.berubah
      ? `Peran ${r.anggota.name} diubah: ${LABEL_PERAN[r.peranLama] || r.peranLama} → ${LABEL_PERAN[r.peranBaru]}`
      : `Peran ${r.anggota.name} tetap ${LABEL_PERAN[r.peranBaru]}`);
  }
  if (aksi === 'tambah-admin') {
    const teks = (n: string) => String(form.get(n) || '');
    const { org, akun, kirim } = await tambahAdminPerusahaan(admin, String(params.id), {
      name: teks('adminName'), email: teks('adminEmail'), password: teks('adminPassword'), phone: teks('adminPhone'),
    });
    return keHalaman(`/admin/perusahaan/${org.id}`, kirim.ok
      ? `Admin master ${akun.email} dibuat. Info login: ${kirim.pesan}`
      : `Admin master ${akun.email} dibuat, tetapi info login GAGAL dikirim (${kirim.pesan}). Sampaikan email & kata sandinya secara manual.`);
  }
  if (aksi === 'hapus') {
    // Kiriman kedua setelah hapus pertama berhasil (Enter / coba lagi saat lambat): jangan
    // tampilkan "tidak ditemukan" — beri tahu bahwa perusahaannya memang sudah terhapus.
    if (!getOrganization(String(params.id))) {
      const sudah = db.prepare("SELECT payload FROM platform_audit WHERE action='perusahaan.hapus' AND target=? ORDER BY created_at DESC LIMIT 1").get(String(params.id)) as any;
      if (sudah) return keHalaman('/admin/perusahaan', `${JSON.parse(sudah.payload || '{}').nama || 'Perusahaan itu'} sudah terhapus permanen`);
    }
    const r = hapusPerusahaanPermanen(admin, String(params.id), String(form.get('konfirmasi') || ''));
    return keHalaman('/admin/perusahaan', `${r.nama} dihapus permanen (${r.invoice} invoice, ${r.pelanggan} pelanggan, ${r.karyawan} karyawan)`);
  }
  if (aksi !== 'aktifkan' && aksi !== 'nonaktifkan') throw new Error('Aksi tidak dikenal');
  const org = setPerusahaanAktif(admin, String(params.id), aksi === 'aktifkan');
  return keHalaman(
    `/admin/perusahaan/${org.id}`,
    aksi === 'aktifkan' ? `${org.name} diaktifkan kembali` : `${org.name} dinonaktifkan. Penggunanya tidak bisa masuk sampai diaktifkan lagi.`,
  );
});
