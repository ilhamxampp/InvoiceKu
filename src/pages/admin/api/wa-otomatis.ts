import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../lib/adminAuth';
import { auditPlatform } from '../../../lib/platform';
import { getOrganization } from '../../../lib/db';
import { wajibSiaran } from '../../../lib/siaranWa';
import { simpanTemplateWa, definisiWa } from '../../../lib/waTemplate';

/**
 * Simpan / kembalikan ke bawaan satu template WA otomatis untuk satu perusahaan.
 * Hanya super admin utama & Owner (sama dengan Pesan WhatsApp massal) — dicek di server.
 */
export const POST: APIRoute = aksiAdmin('/admin/wa/otomatis', ({ admin, form }) => {
  wajibSiaran(admin);
  const org = getOrganization(String(form.get('org') || ''));
  if (!org) throw new Error('Pilih perusahaan dulu');
  const jenis = String(form.get('jenis') || '');
  const d = definisiWa(jenis);
  if (!d) throw new Error('Jenis template tidak dikenal');
  const bawaan = String(form.get('action') || '') === 'bawaan';
  const t = simpanTemplateWa({ id: `platform:${admin.id}`, nama: admin.name }, org.id, jenis, bawaan ? '' : form.get('isi'), bawaan ? true : form.getAll('aktif').includes('yes'));
  auditPlatform(admin.id, 'wa.template_otomatis', org.id, { jenis, isi: t.kustom ? 'kustom' : 'bawaan', aktif: t.aktif });
  // Tanpa "#…": keHalaman menambahkan ?success= di belakang alamat. Halaman menggulir ke ?buka=.
  return keHalaman(`/admin/wa/otomatis?org=${org.id}&buka=${d.jenis}`,
    bawaan ? `"${d.label}" ${org.name} kembali ke template bawaan` : `"${d.label}" ${org.name} disimpan${t.aktif ? '' : ' (dimatikan)'}`);
});
