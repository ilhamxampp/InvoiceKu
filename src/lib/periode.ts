/**
 * Periode daftar dokumen, dibaca dari URL.
 *
 *   ?bulan=2026-10                      satu bulan kalender
 *   ?dari=2026-10-01&sampai=2026-10-15  rentang tanggal kustom (salah satu ujung boleh kosong)
 *   ?periode=semua                      tanpa batas periode
 *
 * Tanpa parameter apa pun dipakai `bawaan` (biasanya bulan berjalan). Nilai yang bentuknya
 * tidak sah diabaikan, tidak pernah diteruskan mentah ke query.
 */
export type Periode =
  | { jenis: 'bulan'; bulan: string; dari: string; sampai: string }
  | { jenis: 'rentang'; dari?: string; sampai?: string }
  | { jenis: 'semua' };

const POLA_BULAN = /^\d{4}-(0[1-9]|1[0-2])$/;
const POLA_TANGGAL = /^\d{4}-\d{2}-\d{2}$/;

/** "17/10/2026", "17-10-2026" atau "17102026" -> "2026-10-17"; bentuk ISO dibiarkan. */
const keIso = (nilai: string) => {
  const t = nilai.trim();
  const m = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/) || t.match(/^(\d{2})(\d{2})(\d{4})$/);
  return m ? `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}` : t;
};

const tanggalSah = (masukan: string | null) => {
  const nilai = masukan ? keIso(masukan) : masukan;
  if (!nilai || !POLA_TANGGAL.test(nilai)) return undefined;
  const d = new Date(`${nilai}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === nilai ? nilai : undefined;
};

/** Hari terakhir bulan "YYYY-MM" sebagai "YYYY-MM-DD". */
const akhirBulan = (bulan: string) => {
  const [t, b] = bulan.split('-').map(Number) as [number, number];
  return `${bulan}-${String(new Date(Date.UTC(t, b, 0)).getUTCDate()).padStart(2, '0')}`;
};

export const periodeBulan = (bulan: string): Periode => ({ jenis: 'bulan', bulan, dari: `${bulan}-01`, sampai: akhirBulan(bulan) });

export function bacaPeriode(params: URLSearchParams, bawaan: string | 'semua'): Periode {
  if (params.get('periode') === 'semua') return { jenis: 'semua' };
  const bulan = params.get('bulan') || '';
  if (POLA_BULAN.test(bulan)) return periodeBulan(bulan);
  let dari = tanggalSah(params.get('dari'));
  let sampai = tanggalSah(params.get('sampai'));
  if (dari || sampai) {
    // Ujung yang tertukar dibalik saja, bukan dianggap kosong.
    if (dari && sampai && dari > sampai) [dari, sampai] = [sampai, dari];
    return { jenis: 'rentang', dari, sampai };
  }
  return bawaan === 'semua' ? { jenis: 'semua' } : periodeBulan(bawaan);
}

/** "2026-10" digeser n bulan, mis. geserBulan('2026-01', -1) = '2025-12'. */
export const geserBulan = (bulan: string, n: number) => {
  const [t, b] = bulan.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(t, b - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

/** "2026-10" -> "Oktober 2026". */
export const namaBulan = (bulan: string) => {
  const [t, b] = bulan.split('-').map(Number) as [number, number];
  return new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(t, b - 1, 1)));
};
