import type { APIRoute } from 'astro';
import { formHandler, ok } from '../../../lib/http';
import { deleteRecurring, setRecurringActive } from '../../../lib/db';

export const POST: APIRoute = formHandler('/recurring', ({ user, form, params }) => {
  const action = String(form.get('action') || '');
  if (action === 'delete') {
    const row = deleteRecurring(params.id!, user.organization_id, user.id);
    return ok('/recurring', `Template "${row.name}" dihapus`);
  }
  if (action === 'pause' || action === 'resume') {
    const row = setRecurringActive(params.id!, user.organization_id, action === 'resume', user.id);
    return ok('/recurring', `Template "${row.name}" ${action === 'resume' ? 'diaktifkan kembali' : 'dijeda'}`);
  }
  throw new Error('Aksi tidak dikenal');
});
