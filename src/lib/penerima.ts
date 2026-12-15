import { createCustomer, type CustomerSource } from './db';
import { penerimaSchema, PENERIMA_BARU } from './validate';

/**
 * Menentukan pelanggan sebuah dokumen: yang dipilih dari daftar, atau yang baru diketik.
 *
 * Penerima baru langsung menjadi pelanggan. Menyimpan nama lepas pada dokumennya saja
 * akan memutus rantai sesudahnya — konversi penawaran ke invoice, portal, pencatatan
 * pembayaran, dan riwayat pelanggan semuanya bertumpu pada satu baris pelanggan yang
 * nyata. Asalnya dicatat di kolom `source` — 'quote' atau 'invoice' — supaya baris yang
 * lahir dari jalan pintas ini bisa dibedakan dari pelanggan yang didaftarkan sungguhan,
 * dan terlihat dari dokumen mana ia muncul pertama kali.
 *
 * Dipakai bersama oleh /api/quotes dan /api/invoices: aturan yang sama di kedua pintu.
 */
export function pelangganDari(input: { form: FormData; customerId: string; organizationId: string; actorId: string; asal: CustomerSource }): string {
  if (input.customerId !== PENERIMA_BARU) return input.customerId;

  const teks = (nama: string) => String(input.form.get(nama) || '').trim();
  const penerima = penerimaSchema.parse({
    type: teks('penerimaType') || 'company',
    name: teks('penerimaName'),
    email: teks('penerimaEmail'),
    phone: teks('penerimaPhone'),
    address: teks('penerimaAddress'),
  });

  return createCustomer({
    organizationId: input.organizationId,
    name: penerima.name,
    email: penerima.email || undefined,
    phone: penerima.phone || undefined,
    address: penerima.address || undefined,
    type: penerima.type,
    source: input.asal,
    actorId: input.actorId,
  }).id;
}
