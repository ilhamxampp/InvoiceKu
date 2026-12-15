/**
 * Uraian baris tagihan yang boleh berisi beberapa baris: judul lalu detail spesifikasi.
 *
 * Disimpan sebagai SATU teks dengan baris baru (\n) di kolom `description` — tidak ada
 * kolom terpisah untuk detail. Dengan begitu dokumen lama (satu baris) tetap tampil persis
 * seperti dulu, dan menyalin item (penawaran ke invoice, template berulang) membawa
 * seluruh uraian tanpa perlu tahu bentuknya.
 */

/** Panjang maksimum uraian satu baris tagihan, termasuk seluruh baris detailnya. */
export const PANJANG_URAIAN_MAKS = 2000;

/**
 * Merapikan uraian dari form: baris baru Windows (\r\n) disamakan menjadi \n, spasi di
 * ujung setiap baris dibuang, dan baris kosong di awal/akhir dihapus. Baris kosong DI
 * TENGAH dipertahankan karena bisa jadi disengaja sebagai pemisah kelompok detail.
 */
export function rapikanUraian(teks: string): string {
  return String(teks ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((baris) => baris.replace(/\s+$/, ''))
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}

/** Memecah uraian menjadi judul (baris pertama) dan detail (sisanya, apa adanya). */
export function pecahUraian(teks: string | null | undefined): { judul: string; detail: string } {
  const rapi = rapikanUraian(String(teks ?? ''));
  const potong = rapi.indexOf('\n');
  if (potong < 0) return { judul: rapi, detail: '' };
  return { judul: rapi.slice(0, potong), detail: rapi.slice(potong + 1) };
}
