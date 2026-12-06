import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { createInvoice, sendInvoice, jumlahSetSah } from '../../lib/db';
import { pelangganDari } from '../../lib/penerima';
import { kirimSekali } from '../../lib/dokumenHapus';
import { checkbox, invoiceSchema, parseItems, parsePpn } from '../../lib/validate';

export const POST: APIRoute = formHandler('/invoices/new', ({ user, form }) => kirimSekali(user.organization_id, form, 'invoice', () => {
  const input = invoiceSchema.parse({ ...Object.fromEntries(form), sendNow: checkbox(form, 'sendNow') });
  const items = parseItems(form);
  const customerId = pelangganDari({ form, customerId: input.customerId, organizationId: user.organization_id, actorId: user.id, asal: 'invoice' });

  const invoice = createInvoice({
    organizationId: user.organization_id,
    customerId,
    items,
    issueDate: input.issueDate,
    dueDate: input.dueDate,
    lokasi: input.lokasi ?? '',
    notes: input.notes,
    status: 'draft',
    number: input.number,
    bankAccountId: input.bankAccountId || undefined,
    ppn: parsePpn(form),
    // Isian 'Jumlah set' (bilangan bulat ≥ 1); kiriman lama berupa centang '2 set' tetap dibaca.
    jumlahSet: form.has('jumlahSet') ? jumlahSetSah(form.get('jumlahSet')) : checkbox(form, 'duaSet') ? 2 : 1,
    signerName: input.signerName,
    signerTitle: input.signerTitle,
    keteranganEmail: input.keteranganEmail ?? '',
    keteranganWa: input.keteranganWa ?? '',
    actorId: user.id,
  });
  if (input.sendNow) sendInvoice(invoice.id, user.organization_id, user.id);
  return { id: invoice.id, jawab: ok(`/invoices/${invoice.id}`, input.sendNow ? `Invoice ${invoice.number} dibuat dan dikirim` : `Invoice ${invoice.number} tersimpan sebagai draft`) };
}, (id) => ok(id ? `/invoices/${id}` : '/invoices', 'Invoice ini sudah tersimpan — kiriman ganda diabaikan')));
