import './env';
import { acquireLock, releaseLock, listOrganizations, runAutomation } from './db';
import { processQueue } from './notify';
import { pangkasLog, RETENSI_HARI } from './logLogin';

/**
 * Tugas terjadwal di dalam proses aplikasi.
 *
 *   outbox      sering — mengirim antrean pesan WhatsApp/email (mode simulasi bila kredensial kosong)
 *   automation  jarang — menandai invoice yang lewat jatuh tempo (status "Jatuh Tempo")
 *   pangkas_log tiap 6 jam — menghapus log login yang lebih tua dari 180 hari
 *
 * BELUM ADA: penjadwal pengingat otomatis H-3 / Hari-H / H+3. Pengingat saat ini dikirim
 * manual per invoice atau massal lewat tombol "Tagih semua yang belum lunas".
 *
 * Setiap tugas dijaga kunci sewa (scheduler_runs) supaya putaran yang lambat tidak bertumpuk.
 */

const OUTBOX_LOCK = 'outbox';
const AUTOMATION_LOCK = 'automation';

const enabled = () => process.env.SCHEDULER_ENABLED !== 'false';
const outboxIntervalMs = () => Number(process.env.SCHEDULER_OUTBOX_INTERVAL_MS || 30_000) || 30_000;
const automationIntervalMs = () => Number(process.env.SCHEDULER_AUTOMATION_INTERVAL_MS || 3_600_000) || 3_600_000;

const lease = (intervalMs: number) => Math.max(intervalMs * 5, 60_000);

export type TaskResult = { ran: boolean; detail?: unknown; reason?: string };

export async function runOutboxTask(): Promise<TaskResult> {
  if (!acquireLock(OUTBOX_LOCK, lease(outboxIntervalMs()))) {
    return { ran: false, reason: 'putaran sebelumnya masih berjalan' };
  }
  try {
    const total = { sent: 0, mock: 0, skipped: 0, failed: 0, retry: 0 };
    for (const org of listOrganizations()) {
      const hasil = await processQueue(org.id);
      for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += hasil[key];
    }
    releaseLock(OUTBOX_LOCK, total);
    return { ran: true, detail: total };
  } catch (error) {
    releaseLock(OUTBOX_LOCK, `error: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

/** Menandai invoice yang lewat jatuh tempo. */
export function runAutomationTask(): TaskResult {
  if (!acquireLock(AUTOMATION_LOCK, lease(automationIntervalMs()))) {
    return { ran: false, reason: 'putaran sebelumnya masih berjalan' };
  }
  try {
    const total = { overdue: 0 };
    for (const org of listOrganizations()) total.overdue += runAutomation(org.id).overdue;
    releaseLock(AUTOMATION_LOCK, total);
    return { ran: true, detail: total };
  } catch (error) {
    releaseLock(AUTOMATION_LOCK, `error: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

export async function runScheduledTasks() {
  const automation = runAutomationTask();
  const outbox = await runOutboxTask();
  return { automation, outbox };
}

/**
 * Timer disimpan di globalThis karena `astro dev` mengevaluasi ulang modul saat hot reload;
 * tanpa penanda ini setiap simpan berkas menambah satu set timer baru.
 */
const SCHEDULER_KEY = Symbol.for('invoiceku.scheduler.started');
const globalStore = globalThis as unknown as Record<symbol, boolean | undefined>;

const jalankan = (nama: string, tugas: () => unknown | Promise<unknown>) => {
  void (async () => {
    try {
      await tugas();
    } catch (error) {
      console.error(`[invoiceku] tugas terjadwal "${nama}" gagal:`, error instanceof Error ? error.message : error);
    }
  })();
};

/** Dipanggil dari middleware pada permintaan pertama. Aman dipanggil berulang kali. */
export function ensureScheduler() {
  if (globalStore[SCHEDULER_KEY]) return;
  globalStore[SCHEDULER_KEY] = true;

  if (!enabled()) {
    console.log('[invoiceku] scheduler dimatikan lewat SCHEDULER_ENABLED=false');
    return;
  }

  const outbox = setInterval(() => jalankan('outbox', runOutboxTask), outboxIntervalMs());
  const automation = setInterval(() => jalankan('automation', runAutomationTask), automationIntervalMs());
  const pangkas = setInterval(() => jalankan('pangkas_log', runPangkasLog), 6 * 3_600_000);
  // unref: timer tidak boleh menahan proses tetap hidup saat server diminta berhenti.
  outbox.unref?.();
  automation.unref?.();
  pangkas.unref?.();

  console.log(`[invoiceku] scheduler aktif — antrean tiap ${Math.round(outboxIntervalMs() / 1000)} detik, otomasi tiap ${Math.round(automationIntervalMs() / 60_000)} menit`);

  jalankan('automation', runAutomationTask);
  jalankan('pangkas_log', runPangkasLog);
}

function runPangkasLog() {
  const r = pangkasLog();
  if (r.login) console.log(`[invoiceku] log login > ${RETENSI_HARI} hari dihapus: ${r.login}`);
}
