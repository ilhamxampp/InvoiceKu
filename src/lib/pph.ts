/**
 * Potongan PPh pada pembayaran (bukti potong).
 *
 * Dua cara isi per kwitansi:
 *   persen   potongan = Nominal tagihan x tarif, dibulatkan ke rupiah utuh
 *   nominal  potongan diketik langsung, mis. disalin dari bukti potong
 *
 * Catatan pajak: dasar PPh 23 menurut aturan adalah DPP (jumlah bruto sebelum PPN), bukan
 * grand total yang sudah memuat PPN. Mode persen di sini mengikuti permintaan bisnis —
 * Nominal tagihan x tarif. Bila angka pada bukti potong berbeda, pakai mode nominal dan
 * salin angkanya; angka bukti potong itulah yang berlaku.
 */

export const PPH_MODE = ['persen', 'nominal'] as const;
export type PphMode = (typeof PPH_MODE)[number];

/** Tarif bawaan mode persen: PPh 23 atas jasa. */
export const PPH_TARIF_BAWAAN = 2;

export type Pph = { mode: PphMode; rate: number | null; amount: number };

/**
 * Menghitung potongan dari isian form. Tidak percaya angka hasil hitungan peramban —
 * persen selalu dihitung ulang di sini.
 */
export function hitungPph(nominalTagihan: number, input: { mode?: string; rate?: unknown; nominal?: unknown }): Pph {
  const mode: PphMode = input.mode === 'nominal' ? 'nominal' : 'persen';
  if (mode === 'persen') {
    const rate = Number(input.rate ?? 0);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('Tarif PPh harus 0–100%');
    const rapi = Math.round(rate * 100) / 100;
    return { mode, rate: rapi, amount: Math.round((nominalTagihan * rapi) / 100) };
  }
  const nominal = Number(input.nominal ?? 0);
  if (!Number.isFinite(nominal) || nominal < 0) throw new Error('Potongan PPh tidak boleh negatif');
  if (!Number.isInteger(nominal)) throw new Error('Potongan PPh harus bilangan bulat rupiah');
  return { mode, rate: null, amount: nominal };
}

/** Label baris potongan di kwitansi: tarif hanya disebut bila mode persen. */
export const labelPph = (p: { pph_mode?: string | null; pph_rate?: number | null }) =>
  p.pph_mode === 'persen' && p.pph_rate != null
    ? `Potongan PPh (${new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(Number(p.pph_rate))}%)`
    : 'Potongan PPh';
