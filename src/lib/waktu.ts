import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Format tanggal & jam terpusat untuk SELURUH aplikasi (invoiceku.test, /admin, staff.invoiceku.test).
 *
 *   formatTanggal(v, zona?)        30/10/2026
 *   formatTanggalJam(v, zona?)     30/10/2026 08:15
 *   formatJam(v, zona?, label?)    08:15  /  08:15 WITA
 *   hariIni(zona?)                 "2026-10-30" — batas hari dalam zona itu, bukan zona server
 *
 * Database menyimpan cap waktu ISO UTC dan tanggal kalender "YYYY-MM-DD"; konversi zona
 * hanya terjadi di sini, saat ditampilkan. Tanggal kalender (jatuh tempo, tanggal lahir, …)
 * tidak punya zona, jadi hanya disusun ulang tanpa digeser.
 *
 * Zona bawaan tiap permintaan diatur middleware (denganZona): zona perusahaan pengguna di
 * invoiceku.test & staff, WIB di /admin dan proses latar. Absen selalu memakai zonanya sendiri
 * (zona kantor tempat absen) — pemanggilnya meneruskan zona itu secara eksplisit.
 */
export const ZONA_BAWAAN = 'Asia/Jakarta';
export const LABEL_ZONA: Record<string, string> = { 'Asia/Jakarta': 'WIB', 'Asia/Makassar': 'WITA', 'Asia/Jayapura': 'WIT' };
export const PILIHAN_ZONA = Object.entries(LABEL_ZONA).map(([zona, label]) => ({ zona, label: `${label} (${zona})` }));
/** Zona yang dikenal, atau WIB. */
export const zonaSah = (z: unknown) => (typeof z === 'string' && LABEL_ZONA[z] ? z : ZONA_BAWAAN);

const konteks = new AsyncLocalStorage<{ zona: string }>();
/** Jalankan `fn` dengan zona bawaan `zona` (dipakai middleware per permintaan). */
export const denganZona = <T>(zona: unknown, fn: () => T): T => konteks.run({ zona: zonaSah(zona) }, fn);
/** Zona bawaan permintaan saat ini (WIB di luar permintaan). */
export const zonaAktif = () => konteks.getStore()?.zona || ZONA_BAWAAN;

const POLA_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

/** Date dari nilai DB. "2026-10-30 03:00:00" (CURRENT_TIMESTAMP SQLite) adalah UTC. */
function keDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  let s = String(value ?? '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) s = `${s.replace(' ', 'T')}Z`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function bagian(d: Date, zona: string) {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat('en-GB', { timeZone: zona, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d)) p[x.type] = x.value;
  return p as { day: string; month: string; year: string; hour: string; minute: string };
}

/** 30/10/2026. Tanggal kalender "YYYY-MM-DD" disusun ulang apa adanya; cap waktu dikonversi ke `zona`. */
export function formatTanggal(value: unknown, zona?: string | null): string {
  const s = String(value ?? '').trim();
  if (POLA_TANGGAL.test(s)) return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
  const d = keDate(value);
  if (!d) return '—';
  const p = bagian(d, zonaSah(zona ?? zonaAktif()));
  return `${p.day}/${p.month}/${p.year}`;
}

/** 30/10/2026 08:15 (24 jam). `label` menambah zona: 30/10/2026 08:15 WITA. */
export function formatTanggalJam(value: unknown, zona?: string | null, label = false): string {
  const d = keDate(value);
  if (!d) return '—';
  const z = zonaSah(zona ?? zonaAktif());
  const p = bagian(d, z);
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}${label ? ` ${LABEL_ZONA[z]}` : ''}`;
}

/** 08:15, atau 08:15 WITA dengan `label`. Kosong bila tidak ada nilai. */
export function formatJam(value: unknown, zona?: string | null, label = false): string {
  const d = keDate(value);
  if (!d) return '';
  const z = zonaSah(zona ?? zonaAktif());
  const p = bagian(d, z);
  return `${p.hour}:${p.minute}${label ? ` ${LABEL_ZONA[z]}` : ''}`;
}

/**
 * Tanggal kalender dari isian form → "YYYY-MM-DD", atau null bila kosong / tidak ada di kalender.
 * Menerima "YYYY-MM-DD" (nilai input type=date) maupun "dd/mm/yyyy" (tautan & data lama), supaya
 * format penyimpanan tetap ISO sementara tampilan tetap dd/mm/yyyy.
 */
export function isoDariIsian(v: unknown): string | null {
  const t = String(v ?? '').trim();
  const iso = POLA_TANGGAL.test(t) ? t : (() => {
    const m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    return m ? `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}` : '';
  })();
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

/** Tanggal kalender "YYYY-MM-DD" saat `d` di zona `zona` (bawaan: zona permintaan). */
export const hariIni = (zona?: string | null, d = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: zonaSah(zona ?? zonaAktif()), year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
/** "Kamis, 30/10/2026" untuk tanggal kalender "YYYY-MM-DD". */
export const formatHariTanggal = (tanggal: string) =>
  POLA_TANGGAL.test(tanggal) ? `${HARI[new Date(`${tanggal}T00:00:00Z`).getUTCDay()]}, ${formatTanggal(tanggal)}` : formatTanggal(tanggal);
