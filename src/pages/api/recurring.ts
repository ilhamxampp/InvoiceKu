import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../lib/http';
import { createRecurring } from '../../lib/db';
import { checkbox, parseItems, parsePpn, recurringSchema } from '../../lib/validate';

export const POST: APIRoute = formHandler('/recurring/new', ({ user, form }) => {
  const input = recurringSchema.parse({ ...Object.fromEntries(form), autoSend: checkbox(form, 'autoSend') });
  createRecurring({ organizationId: user.organization_id, ...input, items: parseItems(form), ppn: parsePpn(form), actorId: user.id });
  return ok('/recurring', `Template "${input.name}" aktif dan dijadwalkan mulai ${input.nextRunAt}`);
});
