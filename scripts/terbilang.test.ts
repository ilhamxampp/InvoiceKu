// Unit test terbilang invoice: `npm run test:unit` (node --test, Node ≥ 23 menjalankan .ts langsung).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { terbilang } from '../src/lib/terbilang.ts';

const KASUS: [number, string][] = [
  [0, '# Nol Rupiah'],
  [11, '# Sebelas Rupiah'],
  [15, '# Lima Belas Rupiah'],
  [100, '# Seratus Rupiah'],
  [1000, '# Seribu Rupiah'],
  [1500, '# Seribu Lima Ratus Rupiah'],
  [21000, '# Dua Puluh Satu Ribu Rupiah'],
  [123456789, '# Seratus Dua Puluh Tiga Juta Empat Ratus Lima Puluh Enam Ribu Tujuh Ratus Delapan Puluh Sembilan Rupiah'],
  [45678901, '# Empat Puluh Lima Juta Enam Ratus Tujuh Puluh Delapan Ribu Sembilan Ratus Satu Rupiah'],
  [10, '# Sepuluh Rupiah'],
  [19, '# Sembilan Belas Rupiah'],
  [200, '# Dua Ratus Rupiah'],
  [2000, '# Dua Ribu Rupiah'],
  [111111, '# Seratus Sebelas Ribu Seratus Sebelas Rupiah'],
  [1000000, '# Satu Juta Rupiah'],
  [2500000000, '# Dua Miliar Lima Ratus Juta Rupiah'],
  [3000000000000, '# Tiga Triliun Rupiah'],
  [1500.4, '# Seribu Lima Ratus Rupiah'],
  [1500.6, '# Seribu Lima Ratus Satu Rupiah'],
];

for (const [angka, harap] of KASUS) {
  test(`terbilang(${angka})`, () => assert.equal(terbilang(angka), harap));
}
