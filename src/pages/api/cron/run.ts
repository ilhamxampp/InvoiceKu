import type { APIRoute } from 'astro';
import { timingSafeEqual } from 'node:crypto';
import { runScheduledTasks } from '../../../lib/scheduler';

/**
 * Pemicu tugas terjadwal dari luar (cron OS, systemd timer, uptime monitor).
 *
 * Scheduler in-process sudah menjalankan tugas yang sama, jadi endpoint ini bersifat
 * cadangan — berguna bila SCHEDULER_ENABLED=false, atau untuk memaksa satu putaran
 * tanpa menunggu interval berikutnya. Kunci sewa di dalam tugas membuat pemanggilan
 * ganda tetap aman.
 *
 * Tidak memakai sesi login (cron tidak punya cookie), jadi diamankan dengan token
 * bersama. Tanpa CRON_TOKEN yang terisi, endpoint ini menolak semua permintaan.
 *
 * CARA MEMANGGIL — dua bentuk yang didukung:
 *
 *   curl -H "x-cron-token: <token>" https://domain/api/cron/run              (GET)
 *   curl -H "x-cron-token: <token>" -H "Content-Type: application/json" \
 *        -X POST https://domain/api/cron/run -d '{}'
 *
 * `POST` TANPA content-type akan ditolak 403 pada server hasil build. Itu bukan bug:
 * proteksi CSRF bawaan Astro (aktif hanya di produksi) memperlakukan POST semacam itu
 * sebagai submit form lintas situs. Webhook provider tidak terkena karena mereka selalu
 * mengirim JSON. Untuk cron, GET adalah bentuk yang paling aman dari salah paham.
 */

const safeEqual = (a: string, b: string) => {
  const kiri = Buffer.from(a);
  const kanan = Buffer.from(b);
  return kiri.length === kanan.length && timingSafeEqual(kiri, kanan);
};

async function handle(request: Request, url: URL) {
  const expected = process.env.CRON_TOKEN || '';
  if (!expected) {
    return Response.json({ error: 'CRON_TOKEN belum diatur di environment' }, { status: 503 });
  }
  const sent = request.headers.get('x-cron-token') || url.searchParams.get('token') || '';
  if (!safeEqual(sent, expected)) {
    return Response.json({ error: 'Token cron tidak cocok' }, { status: 401 });
  }

  const hasil = await runScheduledTasks();
  return Response.json({ ok: true, ...hasil });
}

export const POST: APIRoute = ({ request, url }) => handle(request, url);
// GET disediakan karena banyak penjadwal sederhana hanya bisa melakukan GET.
export const GET: APIRoute = ({ request, url }) => handle(request, url);
