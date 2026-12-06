/**
 * Nominal rupiah dalam huruf untuk invoice — dipakai di layar, cetak/PDF, dan editor invoice
 * (sisi browser). Tanpa impor apa pun supaya bisa diuji langsung dengan `node --test`.
 *
 *   terbilang(32138163) → "# Tiga Puluh Dua Juta Seratus Tiga Puluh Delapan Ribu Seratus Enam Puluh Tiga Rupiah"
 *
 * Nilai dibulatkan ke rupiah terdekat (sen diabaikan). Kwitansi memakai gaya kalimat sendiri
 * (terbilangKalimat di format.ts) dan tidak berubah.
 */
const SATUAN = ['', 'Satu', 'Dua', 'Tiga', 'Empat', 'Lima', 'Enam', 'Tujuh', 'Delapan', 'Sembilan'];

function eja(n: number): string {
  if (n < 10) return SATUAN[n]!;
  if (n === 10) return 'Sepuluh';
  if (n === 11) return 'Sebelas';
  if (n < 20) return `${SATUAN[n - 10]} Belas`;
  if (n < 100) return `${SATUAN[Math.floor(n / 10)]} Puluh${n % 10 ? ` ${eja(n % 10)}` : ''}`;
  if (n < 200) return `Seratus${n % 100 ? ` ${eja(n % 100)}` : ''}`;
  if (n < 1000) return `${SATUAN[Math.floor(n / 100)]} Ratus${n % 100 ? ` ${eja(n % 100)}` : ''}`;
  if (n < 2000) return `Seribu${n % 1000 ? ` ${eja(n % 1000)}` : ''}`;
  if (n < 1e6) return `${eja(Math.floor(n / 1000))} Ribu${n % 1000 ? ` ${eja(n % 1000)}` : ''}`;
  if (n < 1e9) return `${eja(Math.floor(n / 1e6))} Juta${n % 1e6 ? ` ${eja(n % 1e6)}` : ''}`;
  if (n < 1e12) return `${eja(Math.floor(n / 1e9))} Miliar${n % 1e9 ? ` ${eja(n % 1e9)}` : ''}`;
  return `${eja(Math.floor(n / 1e12))} Triliun${n % 1e12 ? ` ${eja(n % 1e12)}` : ''}`;
}

export function terbilang(angka: number): string {
  const n = Math.round(Math.abs(Number(angka) || 0));
  return `# ${n === 0 ? 'Nol' : eja(n)} Rupiah`;
}
