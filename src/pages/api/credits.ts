import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { createCredit } from '../../lib/db';
import { money } from '../../lib/format';

/** Menerbitkan credit manual — mis. potongan harga atau pengembalian dana. */
export const POST: APIRoute = formHandler('/credits', ({ user, form }) => {
  const credit = createCredit({
    organizationId: user.organization_id,
    customerId: String(form.get('customerId') || ''),
    amount: Math.round(Number(form.get('amount') || 0)),
    notes: String(form.get('notes') || ''),
    actorId: user.id,
  });
  return ok('/credits', `Credit ${credit.number} senilai ${money(credit.amount)} diterbitkan untuk ${credit.customer_name}`);
});
