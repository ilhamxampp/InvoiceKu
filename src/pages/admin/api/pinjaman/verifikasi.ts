import type { APIRoute } from 'astro';
import { aksiAdmin, keHalaman } from '../../../../lib/adminAuth';
import { auditPlatform } from '../../../../lib/platform';
import { verifikasiCicilan } from '../../../../lib/cicilan';
import { kabarTemplate } from '../../../../lib/akunStaff';
import { jalurLokal } from '../../../../lib/portal';
import { namaBulan } from '../../../../lib/periode';
import { money } from '../../../../lib/format';

/** Dashboard admin: setujui / tolak bukti transfer cicilan karyawan perusahaan mana pun. */
export const POST: APIRoute = aksiAdmin('/admin/pinjaman', ({ admin, form }) => {
  const setuju = String(form.get('aksi') || '') === 'setujui';
  const c = verifikasiCicilan({ oleh: `platform:${admin.id}`, nama: admin.name }, null, form.get('id'), setuju, form.get('alasan'));
  kabarTemplate(c.karyawan_id, setuju ? 'cicilan_lunas' : 'cicilan_ditolak', {
    urutan: c.urutan, periode: namaBulan(c.bulan), nominal: money(c.nominal), alasan: c.alasan,
    pinjaman_lunas: c.pinjamanLunas ? ' Seluruh pinjaman Anda kini LUNAS.' : '',
  });
  auditPlatform(admin.id, setuju ? 'cicilan.setujui' : 'cicilan.tolak', c.organization_id, { cicilan: c.id, urutan: c.urutan, nominal: c.nominal });
  return keHalaman(jalurLokal(form.get('kembali'), '/admin/pinjaman'), setuju ? `Cicilan ke-${c.urutan} disetujui — Lunas` : `Bukti cicilan ke-${c.urutan} ditolak`);
});
