import './env';
import { acquireLock, releaseLock, listOrganizations, runAutomation, ranRecently } from './db';
import { processQueue } from './notify';
import { pangkasLog, RETENSI_HARI } from './logLogin';

/**
 * Scheduler in-process.
 *
 * Aplikasi ini memakai SQLite, yang hanya mengizinkan satu penulis pada satu waktu.
 * Menjalankan pekerja terjadwal sebagai proses terpisah berarti dua proses berebut
 * berkas database yang sama; menjalankannya di dalam proses aplikasi membuat semua
 * penulisan terserialisasi secara alami.
 *
 * Dua tugas, dua irama berbeda:
 *   outbox      sering — pesan yang menunggu harus segera dikirim
 *   automation  jarang — menandai invoice terlambat dan menerbitkan invoice berulang
 *               bekerja pada satuan HARI, jadi tiap jam sudah lebih dari cukup
 *   gaji        tiap menit — gaji bulanan dibuat otomatis tgl 1 pukul 00.05 waktu kantor tiap
 *               perusahaan (lib/gajiOtomatis.ts); cek per menit murah karena berhenti di 'sudah dibuat'
 *   ulang tahun tiap 15 menit — ucapan WA ulang tahun karyawan (sekali per orang per tahun,
 *               mulai 07.00 waktu perusahaan; lihat kirimUcapanUlangTahun di lib/akunStaff)
 *
 * Scheduler sengaja TIDAK dinyalakan saat modul dimuat, melainkan pada permintaan HTTP
 * pertama. Dengan begitu `astro build` dan `astro check` — yang juga memuat modul ini —
 * tidak ikut menerbitkan invoice.
 */

const OUTBOX_LOCK = 'outbox';
const AUTOMATION_LOCK = 'automation';
const BACKUP_LOCK = 'backup';
const ULTAH_LOCK = 'ulang_tahun';
const GAJI_LOCK = 'gaji_otomatis';
const gajiIntervalMs = () => Number(process.env.SCHEDULER_GAJI_INTERVAL_MS || 60_000) || 60_000;
const ultahIntervalMs = () => Number(process.env.SCHEDULER_ULTAH_INTERVAL_MS || 900_000) || 900_000;

const enabled = () => process.env.SCHEDULER_ENABLED !== 'false';
const outboxIntervalMs = () => Number(process.env.SCHEDULER_OUTBOX_INTERVAL_MS || 30_000) || 30_000;
const automationIntervalMs = () => Number(process.env.SCHEDULER_AUTOMATION_INTERVAL_MS || 3_600_000) || 3_600_000;
const backupEnabled = () => process.env.BACKUP_ENABLED !== 'false';
const backupIntervalMs = () => Number(process.env.BACKUP_INTERVAL_MS || 86_400_000) || 86_400_000;

/** Sewa kunci dibuat jauh lebih panjang dari intervalnya supaya putaran lambat tidak bertumpuk. */
const lease = (intervalMs: number) => Math.max(intervalMs * 5, 60_000);

export type TaskResult = { ran: boolean; detail?: unknown; reason?: string };

/** Memproses antrean pesan keluar untuk seluruh organisasi. */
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

/** Ucapan ulang tahun karyawan lewat WhatsApp (template WA otomatis per perusahaan). */
export async function runUlangTahunTask(): Promise<TaskResult> {
  if (!acquireLock(ULTAH_LOCK, lease(ultahIntervalMs()))) return { ran: false, reason: 'putaran sebelumnya masih berjalan' };
  try {
    // Dimuat saat dipakai: akunStaff menarik modul portal/karyawan yang tidak dibutuhkan saat build.
    const { kirimUcapanUlangTahun } = await import('./akunStaff');
    const hasil = await kirimUcapanUlangTahun();
    releaseLock(ULTAH_LOCK, hasil);
    return { ran: true, detail: hasil };
  } catch (error) {
    releaseLock(ULTAH_LOCK, `error: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

/** Gaji bulanan otomatis (tgl 1, 00.05 waktu kantor). Juga mengejar ketinggalan setelah server mati. */
export async function runGajiOtomatisTask(pemicu: 'jadwal' | 'cron' = 'jadwal'): Promise<TaskResult> {
  if (!acquireLock(GAJI_LOCK, lease(gajiIntervalMs()))) return { ran: false, reason: 'putaran sebelumnya masih berjalan' };
  try {
    const { jalankanGajiOtomatis } = await import('./gajiOtomatis');
    const r = jalankanGajiOtomatis({ pemicu });
    const ringkas = { perusahaan: r.dijalankan, baris: r.dibuat, gagal: r.gagal };
    releaseLock(GAJI_LOCK, ringkas);
    return { ran: true, detail: ringkas };
  } catch (error) {
    releaseLock(GAJI_LOCK, `error: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

/** Menandai invoice terlambat dan menerbitkan invoice berulang yang jadwalnya tiba. */
export function runAutomationTask(): TaskResult {
  if (!acquireLock(AUTOMATION_LOCK, lease(automationIntervalMs()))) {
    return { ran: false, reason: 'putaran sebelumnya masih berjalan' };
  }
  try {
    const total = { overdue: 0, recurringCreated: 0 };
    for (const org of listOrganizations()) {
      const hasil = runAutomation(org.id);
      total.overdue += hasil.overdue;
      total.recurringCreated += hasil.recurringCreated;
    }
    releaseLock(AUTOMATION_LOCK, total);
    return { ran: true, detail: total };
  } catch (error) {
    releaseLock(AUTOMATION_LOCK, `error: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

/**
 * Backup terjadwal DINONAKTIFKAN di salinan demo ini: skrip backup produksi (scripts/backup.mjs)
 * sengaja tidak ikut disalin, dan basis data demo bisa dibuat ulang kapan saja dengan
 * `npm run seed`. Tanda tangan fungsinya dipertahankan supaya pemanggil tidak berubah.
 */
export async function runBackupTask(_opsi: { paksa?: boolean } = {}): Promise<TaskResult> {
  void BACKUP_LOCK; void backupEnabled; void acquireLock; void ranRecently;
  return { ran: false, reason: "backup dinonaktifkan di salinan demo" };
}

/** Menjalankan seluruh tugas sekali. Dipakai scheduler maupun endpoint cron eksternal. */
export async function runScheduledTasks() {
  const automation = runAutomationTask();
  const outbox = await runOutboxTask();
  const backup = await runBackupTask();
  const ulangTahun = await runUlangTahunTask();
  const gaji = await runGajiOtomatisTask('cron');
  return { automation, outbox, backup, ulangTahun, gaji };
}

/**
 * Timer disimpan di globalThis karena `astro dev` mengevaluasi ulang modul saat hot
 * reload. Tanpa penjaga ini, setiap reload menambah satu set timer baru yang tidak
 * pernah dihentikan — dan pekerjaan terjadwal akan berjalan berkali-kali lipat.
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
  // Interval backup dicek lebih sering daripada jaraknya, supaya server yang sering
  // di-restart tetap sempat menyalin — penjaga waktu di dalam tugas yang menentukan
  // apakah salinan benar-benar dibuat.
  const backup = setInterval(() => jalankan('backup', runBackupTask), Math.min(backupIntervalMs(), 3_600_000));
  const ultah = setInterval(() => jalankan('ulang_tahun', runUlangTahunTask), ultahIntervalMs());
  const gaji = setInterval(() => jalankan('gaji_otomatis', () => runGajiOtomatisTask('jadwal')), gajiIntervalMs());
  gaji.unref?.();
  // Log login & log API lebih tua dari 180 hari dihapus (tabel tidak membengkak). Tiap 6 jam.
  const pangkas = setInterval(() => jalankan('pangkas_log', runPangkasLog), 6 * 3_600_000);
  pangkas.unref?.();
  // unref: timer tidak boleh menahan proses tetap hidup saat server diminta berhenti.
  ultah.unref?.();
  outbox.unref?.();
  automation.unref?.();
  backup.unref?.();

  console.log(
    `[invoiceku] scheduler aktif — antrean tiap ${Math.round(outboxIntervalMs() / 1000)} detik, otomasi tiap ${Math.round(automationIntervalMs() / 60_000)} menit, backup tiap ${Math.round(backupIntervalMs() / 3_600_000)} jam`
  );

  // Satu putaran saat start supaya invoice yang terlambat langsung ditandai dan
  // salinan dibuat bila yang terakhir sudah kedaluwarsa — tanpa menunggu interval penuh.
  jalankan('automation', runAutomationTask);
  jalankan('backup', runBackupTask);
  jalankan('ulang_tahun', runUlangTahunTask);
  jalankan('pangkas_log', runPangkasLog);
  // Server baru menyala (mis. mati saat 00.05): langsung kejar gaji periode berjalan.
  jalankan('gaji_otomatis', () => runGajiOtomatisTask('jadwal'));
}

function runPangkasLog() {
  const r = pangkasLog();
  if (r.login || r.api) console.log(`[invoiceku] log > ${RETENSI_HARI} hari dihapus: ${r.login} log login, ${r.api} log API`);
}
