/**
 * KATEGORI CUTI — satu sumber untuk form pengajuan, kuota perusahaan, saldo, dan persetujuan.
 *
 * Dasar hukum:
 *   UU 13/2003 (Ketenagakerjaan, sebagaimana diubah UU 6/2023):
 *     Pasal 79  — cuti tahunan minimal 12 hari kerja (kebijakan perusahaan: 20 hari).
 *     Pasal 93 ayat (4) — pekerja tidak masuk karena: menikah 3 hari; menikahkan, mengkhitankan,
 *       membaptiskan anak 2 hari; istri melahirkan/keguguran 2 hari; suami/istri, orang tua/mertua,
 *       anak/menantu meninggal 2 hari; anggota keluarga serumah meninggal 1 hari.
 *     Pasal 82 ayat (2) — keguguran 1,5 bulan atau sesuai surat keterangan dokter/bidan.
 *   UU 4/2024 (Kesejahteraan Ibu dan Anak pada Fase Seribu Hari Pertama Kehidupan):
 *     Pasal 4 — cuti melahirkan paling singkat 3 bulan pertama, dapat ditambah paling lama 3 bulan
 *       berikutnya bila ada kondisi khusus dengan surat keterangan dokter (total 6 bulan).
 *     Pasal 6 — suami berhak cuti pendampingan istri melahirkan 2 hari, dapat diberikan paling lama
 *       3 hari berikutnya sesuai kesepakatan; istri keguguran 2 hari.
 *
 * Satuan:
 *   lingkup 'tahun'      kuota = jumlah hari per tahun kalender 01/01–31/12 (saldo dihitung).
 *   lingkup 'pengajuan'  kuota = batas lama SATU pengajuan (peristiwa bisa terjadi lebih dari sekali).
 * Hanya Cuti tahunan yang memotong kuota cuti tahunan; kategori lain punya kuotanya sendiri.
 */

export type JenisCuti =
  | 'cuti' | 'menikah' | 'menikahkan_anak' | 'khitan_anak' | 'baptis_anak' | 'kedukaan'
  | 'melahirkan' | 'melahirkan_lanjut' | 'keguguran' | 'dampingi_melahirkan' | 'dampingi_keguguran' | 'sakit';

export type KategoriCuti = {
  jenis: JenisCuti;
  label: string;
  /** Kunci kuota di tabel kuota_cuti (kedukaan memakai dua kunci, lihat HUBUNGAN). */
  kunci: string | null;
  lingkup: 'tahun' | 'pengajuan';
  satuan: 'hari' | 'bulan';
  /** Hanya untuk karyawan berjenis kelamin ini (null = semua). */
  kelamin: 'L' | 'P' | null;
  /** Wajib melampirkan surat keterangan dokter. */
  wajibSurat: boolean;
  /** Cuti luar biasa: boleh menimpa bentrok penugasan dengan catatan koordinasi (aturan v48). */
  luarBiasa: boolean;
  ket: string;
};

export const KATEGORI_CUTI: KategoriCuti[] = [
  { jenis: 'cuti', label: 'Cuti tahunan', kunci: 'cuti', lingkup: 'tahun', satuan: 'hari', kelamin: null, wajibSurat: false, luarBiasa: false,
    ket: 'Memotong kuota cuti tahunan.' },
  { jenis: 'menikah', label: 'Cuti menikah', kunci: 'menikah', lingkup: 'tahun', satuan: 'hari', kelamin: null, wajibSurat: false, luarBiasa: true,
    ket: 'Pernikahan karyawan sendiri.' },
  { jenis: 'menikahkan_anak', label: 'Cuti menikahkan anak', kunci: 'menikahkan_anak', lingkup: 'tahun', satuan: 'hari', kelamin: null, wajibSurat: false, luarBiasa: true,
    ket: 'Pernikahan anak karyawan.' },
  { jenis: 'khitan_anak', label: 'Cuti mengkhitankan anak', kunci: 'khitan_anak', lingkup: 'tahun', satuan: 'hari', kelamin: null, wajibSurat: false, luarBiasa: true,
    ket: 'Khitanan anak karyawan.' },
  { jenis: 'baptis_anak', label: 'Cuti membaptiskan anak', kunci: 'baptis_anak', lingkup: 'tahun', satuan: 'hari', kelamin: null, wajibSurat: false, luarBiasa: true,
    ket: 'Pembaptisan anak karyawan.' },
  { jenis: 'kedukaan', label: 'Cuti kedukaan', kunci: null, lingkup: 'pengajuan', satuan: 'hari', kelamin: null, wajibSurat: false, luarBiasa: true,
    ket: 'Jumlah hari mengikuti hubungan dengan almarhum.' },
  { jenis: 'melahirkan', label: 'Cuti melahirkan', kunci: 'melahirkan', lingkup: 'pengajuan', satuan: 'bulan', kelamin: 'P', wajibSurat: false, luarBiasa: true,
    ket: 'Dasar hukum: UU Nomor 4 Tahun 2024 tentang Kesejahteraan Ibu dan Anak. Perpanjangan diajukan terpisah.' },
  { jenis: 'melahirkan_lanjut', label: 'Perpanjangan cuti melahirkan', kunci: 'melahirkan_lanjut', lingkup: 'pengajuan', satuan: 'bulan', kelamin: 'P', wajibSurat: true, luarBiasa: true,
    ket: 'Untuk kondisi khusus, langsung menyambung cuti melahirkan. Wajib surat keterangan dokter. Dasar hukum: UU Nomor 4 Tahun 2024.' },
  { jenis: 'keguguran', label: 'Cuti keguguran', kunci: 'keguguran', lingkup: 'pengajuan', satuan: 'hari', kelamin: 'P', wajibSurat: true, luarBiasa: true,
    ket: '1,5 bulan (45 hari). Wajib surat keterangan dokter.' },
  { jenis: 'dampingi_melahirkan', label: 'Cuti mendampingi istri melahirkan', kunci: 'dampingi_melahirkan', lingkup: 'pengajuan', satuan: 'hari', kelamin: 'L', wajibSurat: false, luarBiasa: true,
    ket: '2 hari, dapat ditambah paling lama 3 hari atas persetujuan perusahaan (maksimal 5 hari).' },
  { jenis: 'dampingi_keguguran', label: 'Cuti mendampingi istri keguguran', kunci: 'dampingi_keguguran', lingkup: 'pengajuan', satuan: 'hari', kelamin: 'L', wajibSurat: false, luarBiasa: true,
    ket: 'Istri mengalami keguguran.' },
  { jenis: 'sakit', label: 'Sakit', kunci: 'sakit', lingkup: 'tahun', satuan: 'hari', kelamin: null, wajibSurat: true, luarBiasa: false,
    ket: 'Wajib surat keterangan dokter.' },
];
export const KATEGORI = Object.fromEntries(KATEGORI_CUTI.map((k) => [k.jenis, k])) as Record<JenisCuti, KategoriCuti>;
export const kategoriDari = (jenis: string): KategoriCuti | undefined => KATEGORI[jenis as JenisCuti];

/** Hubungan dengan almarhum (cuti kedukaan) → kunci kuota. */
export const HUBUNGAN: Record<string, { label: string; kunci: 'kedukaan_inti' | 'kedukaan_serumah' }> = {
  pasangan: { label: 'Suami atau istri', kunci: 'kedukaan_inti' },
  orang_tua: { label: 'Orang tua atau mertua', kunci: 'kedukaan_inti' },
  anak: { label: 'Anak atau menantu', kunci: 'kedukaan_inti' },
  serumah: { label: 'Anggota keluarga lain yang tinggal dalam satu rumah', kunci: 'kedukaan_serumah' },
};

/**
 * Kuota yang bisa diatur perusahaan. minimumUU = ketentuan undang-undang: perusahaan boleh
 * MENAIKKAN, tidak boleh menurunkan. null = bebas diatur perusahaan.
 */
export type ButirKuota = { kunci: string; label: string; satuan: 'hari' | 'bulan'; lingkup: 'tahun' | 'pengajuan'; bawaan: number | null; minimumUU: number | null; dasar: string | null; bolehKosong: boolean; ket: string };
export const KUOTA_DIATUR: ButirKuota[] = [
  { kunci: 'cuti', label: 'Cuti tahunan', satuan: 'hari', lingkup: 'tahun', bawaan: 20, minimumUU: 12, dasar: 'UU 13/2003 Pasal 79 (minimal 12 hari)', bolehKosong: false, ket: 'Kebijakan perusahaan 20 hari, di atas minimum undang-undang.' },
  { kunci: 'menikah', label: 'Cuti menikah', satuan: 'hari', lingkup: 'tahun', bawaan: 3, minimumUU: 3, dasar: 'UU 13/2003 Pasal 93 ayat (4)', bolehKosong: false, ket: '' },
  { kunci: 'menikahkan_anak', label: 'Cuti menikahkan anak', satuan: 'hari', lingkup: 'tahun', bawaan: 2, minimumUU: 2, dasar: 'UU 13/2003 Pasal 93 ayat (4)', bolehKosong: false, ket: '' },
  { kunci: 'khitan_anak', label: 'Cuti mengkhitankan anak', satuan: 'hari', lingkup: 'tahun', bawaan: 2, minimumUU: 2, dasar: 'UU 13/2003 Pasal 93 ayat (4)', bolehKosong: false, ket: '' },
  { kunci: 'baptis_anak', label: 'Cuti membaptiskan anak', satuan: 'hari', lingkup: 'tahun', bawaan: 2, minimumUU: 2, dasar: 'UU 13/2003 Pasal 93 ayat (4)', bolehKosong: false, ket: '' },
  { kunci: 'kedukaan_inti', label: 'Cuti kedukaan — suami/istri, orang tua/mertua, anak/menantu', satuan: 'hari', lingkup: 'pengajuan', bawaan: 2, minimumUU: 2, dasar: 'UU 13/2003 Pasal 93 ayat (4)', bolehKosong: false, ket: 'Per peristiwa.' },
  { kunci: 'kedukaan_serumah', label: 'Cuti kedukaan — anggota keluarga lain serumah', satuan: 'hari', lingkup: 'pengajuan', bawaan: 1, minimumUU: 1, dasar: 'UU 13/2003 Pasal 93 ayat (4)', bolehKosong: false, ket: 'Per peristiwa.' },
  { kunci: 'melahirkan', label: 'Cuti melahirkan', satuan: 'bulan', lingkup: 'pengajuan', bawaan: 3, minimumUU: 3, dasar: 'UU 4/2024 Pasal 4', bolehKosong: false, ket: 'Karyawan perempuan.' },
  { kunci: 'melahirkan_lanjut', label: 'Perpanjangan cuti melahirkan', satuan: 'bulan', lingkup: 'pengajuan', bawaan: 3, minimumUU: 3, dasar: 'UU 4/2024 Pasal 4 (paling lama 3 bulan)', bolehKosong: false, ket: 'Kondisi khusus, wajib surat dokter.' },
  { kunci: 'keguguran', label: 'Cuti keguguran', satuan: 'hari', lingkup: 'pengajuan', bawaan: 45, minimumUU: 45, dasar: 'UU 13/2003 Pasal 82 ayat (2) (1,5 bulan)', bolehKosong: false, ket: 'Karyawan perempuan, wajib surat dokter.' },
  { kunci: 'dampingi_melahirkan', label: 'Cuti mendampingi istri melahirkan (maksimal)', satuan: 'hari', lingkup: 'pengajuan', bawaan: 5, minimumUU: 2, dasar: 'UU 4/2024 Pasal 6 (2 hari + paling lama 3 hari)', bolehKosong: false, ket: 'Karyawan laki-laki. Hari ke-3 s.d. ke-5 atas persetujuan perusahaan.' },
  { kunci: 'dampingi_keguguran', label: 'Cuti mendampingi istri keguguran', satuan: 'hari', lingkup: 'pengajuan', bawaan: 2, minimumUU: 2, dasar: 'UU 4/2024 Pasal 6', bolehKosong: false, ket: 'Karyawan laki-laki.' },
  { kunci: 'sakit', label: 'Sakit', satuan: 'hari', lingkup: 'tahun', bawaan: null, minimumUU: null, dasar: null, bolehKosong: true, ket: 'Wajib surat dokter. Kosongkan = tanpa batas.' },
];
export const BUTIR_KUOTA = Object.fromEntries(KUOTA_DIATUR.map((b) => [b.kunci, b])) as Record<string, ButirKuota>;

/** Kategori yang boleh diajukan karyawan dengan jenis kelamin ini (null = belum diisi). */
export const kategoriUntuk = (kelamin: string | null | undefined) =>
  KATEGORI_CUTI.filter((k) => !k.kelamin || k.kelamin === kelamin);

/** Tanggal terakhir untuk lama `n` satuan mulai `mulai` (inklusif): 3 bulan dari 10/01 → 09/04. */
export function tanggalAkhir(mulai: string, n: number, satuan: 'hari' | 'bulan') {
  const [y, m, d] = mulai.split('-').map(Number) as [number, number, number];
  if (satuan === 'hari') return new Date(Date.UTC(y, m - 1, d + n - 1)).toISOString().slice(0, 10);
  // Bulan kalender; tanggal yang tidak ada di bulan tujuan (31/01 + 1 bulan) jatuh ke akhir bulan itu.
  const akhirBulan = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, akhirBulan) - 1)).toISOString().slice(0, 10);
}
export const teksSatuan = (n: number | null, satuan: 'hari' | 'bulan') => (n == null ? 'tanpa batas' : `${n} ${satuan}`);
