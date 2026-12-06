import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../../lib/http';
import { updateInvoice, jumlahSetSah } from '../../../../lib/db';
import { pelangganDari } from '../../../../lib/penerima';
import { checkbox, invoiceSchema, parseItems, parsePpn } from '../../../../lib/validate';

/** Menyimpan perubahan invoice yang belum dibayar (lihat updateInvoice). */
export const POST: APIRoute = formHandler(
  (_request, params) => `/invoices/${params.id}/edit`,
  ({ user, form, params }) => {
    const input = invoiceSchema.parse(Object.fromEntries(form));
    const items = parseItems(form);
    const customerId = pelangganDari({ form, customerId: input.customerId, organizationId: user.organization_id, actorId: user.id, asal: 'invoice' });
    const invoice = updateInvoice(params.id!, user.organization_id, {
      customerId,
      items,
      issueDate: input.issueDate,
      dueDate: input.dueDate,
      lokasi: input.lokasi ?? '',
      notes: input.notes,
      number: input.number,
      bankAccountId: input.bankAccountId || undefined,
      ppn: parsePpn(form),
      // Isian 'Jumlah set' (bilangan bulat ≥ 1); kiriman lama berupa centang '2 set' tetap dibaca.
    jumlahSet: form.has('jumlahSet') ? jumlahSetSah(form.get('jumlahSet')) : checkbox(form, 'duaSet') ? 2 : 1,
      signerName: input.signerName,
      signerTitle: input.signerTitle,
    keteranganEmail: input.keteranganEmail ?? '',
    keteranganWa: input.keteranganWa ?? '',
    }, user.id);
    return ok(`/invoices/${invoice.id}`, `Invoice ${invoice.number} diperbarui`);
  },
);
