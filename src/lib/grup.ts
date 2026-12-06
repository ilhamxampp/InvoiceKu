/**
 * Pengelompokan baris tagihan untuk tampilan dokumen.
 *
 * Grup = baris-baris BERURUTAN dengan judul `grup` yang sama. Baris tanpa judul tidak
 * berkelompok dan tampil seperti daftar biasa. Sub Total grup hanya penjumlahan line_total
 * baris-barisnya untuk dibaca — subtotal, PPN, dan total dokumen tetap dihitung dari
 * seluruh baris seperti sebelumnya, jadi pengelompokan tidak pernah mengubah angka tagihan.
 */

/** Panjang maksimum judul grup. */
export const PANJANG_JUDUL_GRUP_MAKS = 200;

export const rapikanJudulGrup = (nilai: unknown) => String(nilai ?? '').replace(/\s+/g, ' ').trim().slice(0, PANJANG_JUDUL_GRUP_MAKS);

export type Segmen<T> = { judul: string | null; items: T[]; subtotal: number };

/** Memecah daftar item (sudah terurut) menjadi segmen berurutan. */
export function kelompokkan<T extends { grup?: string | null; line_total?: number | string }>(items: T[]): Segmen<T>[] {
  const hasil: Segmen<T>[] = [];
  for (const item of items) {
    const judul = rapikanJudulGrup(item.grup) || null;
    const terakhir = hasil[hasil.length - 1];
    if (terakhir && terakhir.judul === judul) {
      terakhir.items.push(item);
      terakhir.subtotal += Number(item.line_total || 0);
    } else {
      hasil.push({ judul, items: [item], subtotal: Number(item.line_total || 0) });
    }
  }
  return hasil;
}

/** Apakah dokumen ini memakai grup sama sekali. */
export const berkelompok = (items: { grup?: string | null }[]) => items.some((i) => Boolean(rapikanJudulGrup(i.grup)));

/** Judul bagian penutup yang mengumpulkan seluruh item jasa pada dokumen bergrup. */
export const JUDUL_BAGIAN_JASA = 'Jasa';

/**
 * Susunan tampilan dokumen (layar, cetak, PDF).
 *
 * Pada dokumen bergrup, item jasa boleh diisi di grup mana pun, tetapi di dokumen akhir
 * seluruh jasa dipisahkan dari barang: grup-grup hanya berisi barangnya (Sub Total grup =
 * barang saja), lalu satu bagian "Jasa" di paling bawah memuat semua item jasa sesuai
 * urutan isinya, dengan Sub Total sendiri. Dokumen tanpa grup tampil apa adanya.
 *
 * Hanya urutan TAMPILAN yang berubah; item tersimpan tetap dengan grup dan urutannya, dan
 * subtotal/PPN/total dokumen tidak terpengaruh.
 */
export function susunTampilan<T extends { grup?: string | null; line_total?: number | string; category?: string | null }>(items: T[]): Segmen<T>[] {
  if (!berkelompok(items)) return kelompokkan(items);
  const jasa = items.filter((i) => i.category === 'jasa');
  const segmen = kelompokkan(items.filter((i) => i.category !== 'jasa'));
  if (jasa.length) {
    segmen.push({ judul: JUDUL_BAGIAN_JASA, items: jasa, subtotal: jasa.reduce((n, i) => n + Number(i.line_total || 0), 0) });
  }
  return segmen;
}
