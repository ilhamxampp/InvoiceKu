import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { createCustomer } from '../../lib/db';
import { customerSchema } from '../../lib/validate';

export const POST: APIRoute = formHandler('/customers/new', ({ user, form }) => {
  const input = customerSchema.parse(Object.fromEntries(form));
  const customer = createCustomer({ organizationId: user.organization_id, ...input, actorId: user.id });
  return ok(`/customers/${customer.id}`, `Pelanggan ${customer.name} berhasil ditambahkan`);
});
