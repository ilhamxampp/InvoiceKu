import type { APIRoute } from 'astro';
import { formHandler, ok, redirectTo } from '../../lib/http';
import { createQuote, totalDokumen } from '../../lib/db';
import { pelangganDari } from '../../lib/penerima';
import { parseItems, parsePpn, quoteSchema } from '../../lib/validate';
import { kirimSekali, penawaranKembar } from '../../lib/dokumenHapus';

export const POST: APIRoute = formHandler('/quotes/new', ({ user, form }) => kirimSekali(user.organization_id, form, 'quote', () => {
  const input = quoteSchema.parse(Object.fromEntries(form));
  const items = parseItems(form);
  const ppn = parsePpn(form);
  // Penawaran serupa (pelanggan, tanggal, total sama) harus dikonfirmasi dulu. Biasanya
  // dicek di browser (/api/quotes/cek-kembar); ini penjaga untuk kiriman tanpa JavaScript.
  if (input.customerId && form.get('konfirmasiKembar') !== 'ya') {
    const kembar = penawaranKembar(user.organization_id, input.customerId, totalDokumen(items, ppn));
    if (kembar) throw new Error(`Penawaran serupa sudah ada dengan nomor ${kembar}. Periksa daftar penawaran; bila memang perlu, kirim ulang dan setujui peringatannya.`);
  }
  const customerId = pelangganDari({ form, customerId: input.customerId, organizationId: user.organization_id, actorId: user.id, asal: 'quote' });

  const quote = createQuote({
    organizationId: user.organization_id,
    customerId,
    items,
    ppn,
    expiryDate: input.expiryDate,
    notes: input.notes,
    subject: input.subject,
    actorId: user.id,
  });

  // "Cetak & simpan" mendarat langsung di lembar cetak dengan dialog printer terbuka;
  // "Simpan" kembali ke daftar seperti sebelumnya.
  const jawab = String(form.get('aksi') || 'simpan') === 'cetak'
    ? redirectTo(`/quotes/${quote.id}/cetak?auto=1`)
    : ok('/quotes', `Penawaran ${quote.number} berhasil dibuat`);
  return { id: quote.id, jawab };
}, () => ok('/quotes', 'Penawaran ini sudah tersimpan — kiriman ganda diabaikan')));
