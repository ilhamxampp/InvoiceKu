import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { SESSION_COOKIE } from './auth';

/**
 * Pembuatan PDF dengan Chrome headless.
 *
 * Dokumennya tidak digambar ulang di sini: Chrome membuka halaman cetak yang sama
 * persis dengan yang dilihat di layar, lalu mencetaknya. Menggambar ulang lewat pustaka
 * PDF akan melahirkan tata letak kedua yang perlahan menyimpang dari yang di layar —
 * dan yang dikirim ke pelanggan justru versi yang jarang dilihat siapa pun.
 *
 * Seluruh fitur ini opsional. Bila Chrome tidak ada, `pdfTersedia()` bernilai false,
 * tombol PDF tidak ditampilkan, dan aplikasi berjalan persis seperti sebelumnya.
 */

const KANDIDAT_SISTEM = [
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
];

/** Chrome hasil unduhan puppeteer di ~/.cache/puppeteer/<paket>/<versi>/... */
function cariDiCache(): string {
  const akar = process.env.PUPPETEER_CACHE_DIR || join(homedir(), '.cache', 'puppeteer');
  if (!existsSync(akar)) return '';
  for (const paket of ['chrome', 'chrome-headless-shell']) {
    const dir = join(akar, paket);
    if (!existsSync(dir)) continue;
    for (const versi of readdirSync(dir)) {
      for (const relatif of [
        ['chrome-linux64', 'chrome'],
        ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
        ['chrome-win64', 'chrome.exe'],
      ]) {
        const jalur = join(dir, versi, ...relatif);
        if (existsSync(jalur)) return jalur;
      }
    }
  }
  return '';
}

let jalurChrome: string | null = null;

export function chromePath(): string {
  if (jalurChrome !== null) return jalurChrome;
  const dariEnv = process.env.PDF_CHROME_PATH?.trim();
  if (dariEnv && existsSync(dariEnv)) return (jalurChrome = dariEnv);
  const dariCache = cariDiCache();
  if (dariCache) return (jalurChrome = dariCache);
  jalurChrome = KANDIDAT_SISTEM.find((p) => existsSync(p)) || '';
  return jalurChrome;
}

const ARGS_CHROME = ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'];

/**
 * Pustaka sistem milik Chrome yang dipasang di dalam folder aplikasi.
 *
 * Server ini dipasang tanpa hak root, jadi pustaka yang dibutuhkan Chrome (libatk,
 * libasound, libatspi, dan kerabatnya) diekstrak ke chrome-libs/ alih-alih ke /usr/lib.
 * Konsekuensi yang perlu diketahui siapa pun yang mengurus server ini kemudian:
 *
 *   - Pustaka di sini TIDAK ikut pembaruan keamanan apt. Bila kelak sudo tersedia,
 *     pasang paketnya secara normal lalu hapus folder ini — deteksi di bawah akan
 *     otomatis berhenti memakainya.
 *   - Yang dirender Chrome hanya halaman milik aplikasi ini sendiri, bukan halaman
 *     dari internet, sehingga permukaan risikonya sempit.
 *
 * Folder yang tidak ada berarti pustaka sistem dipakai apa adanya.
 */
function pustakaLokal(): string {
  const dariEnv = process.env.PDF_LIB_PATH?.trim();
  if (dariEnv) return dariEnv;
  const bawaan = join(process.cwd(), 'chrome-libs', 'akar', 'usr', 'lib', 'x86_64-linux-gnu');
  return existsSync(bawaan) ? bawaan : '';
}

/** Lingkungan untuk proses Chrome, dengan pustaka lokal didahulukan bila ada. */
function lingkunganChrome(): NodeJS.ProcessEnv | undefined {
  const dir = pustakaLokal();
  if (!dir) return undefined;
  const sebelumnya = process.env.LD_LIBRARY_PATH;
  return { ...process.env, LD_LIBRARY_PATH: sebelumnya ? `${dir}:${sebelumnya}` : dir };
}

/**
 * Apakah Chrome benar-benar bisa DIJALANKAN, bukan sekadar ada berkasnya.
 *
 * Berkas chrome yang terunduh utuh tetap gagal start bila pustaka sistemnya belum
 * lengkap — dan kegagalan itu baru terlihat saat pengguna menekan "Unduh PDF". Jauh
 * lebih baik menyembunyikan tombolnya: fitur yang tidak ada lebih jujur daripada
 * tombol yang selalu berakhir dengan pesan galat.
 *
 * Pemeriksaannya sekali seumur proses, dijalankan di latar. Selama hasilnya belum
 * diketahui, jawabannya false — halaman pertama sesudah aplikasi menyala bisa jadi
 * belum menampilkan tombol, dan itu jauh lebih murah daripada menyalakan Chrome pada
 * setiap permintaan halaman.
 */
let chromeSiap: boolean | null = null;
let pemeriksaan: Promise<boolean> | null = null;

async function ujiChrome(): Promise<boolean> {
  const executablePath = chromePath();
  if (!executablePath) return false;
  try {
    const { default: puppeteer } = await import('puppeteer-core');
    const browser = await puppeteer.launch({ executablePath, headless: true, args: ARGS_CHROME, env: lingkunganChrome(), timeout: 20_000 });
    await browser.close();
    console.log('[invoiceku] ekspor PDF aktif —', executablePath);
    return true;
  } catch (error) {
    console.warn('[invoiceku] ekspor PDF nonaktif:', error instanceof Error ? error.message.slice(0, 200) : String(error));
    return false;
  }
}

export function pdfTersedia(): boolean {
  if (chromeSiap === null) {
    if (!pemeriksaan) pemeriksaan = ujiChrome().then((hasil) => (chromeSiap = hasil));
    return false;
  }
  return chromeSiap;
}

// Diperiksa saat modul dimuat supaya tombolnya sudah benar pada permintaan pertama.
void pdfTersedia();

/**
 * Alamat internal aplikasi, dipakai Chrome untuk membuka halaman cetak.
 *
 * Sengaja lewat 127.0.0.1, bukan domain publik: kalau lewat domain, pembuatan PDF ikut
 * bergantung pada DNS, sertifikat TLS, dan jaringan keluar — tiga hal yang bisa jatuh
 * sendiri-sendiri padahal aplikasinya sehat.
 */
const basisInternal = () => process.env.PDF_BASE_URL?.trim() || `http://127.0.0.1:${process.env.PORT || 4321}`;

/**
 * Satu PDF pada satu waktu.
 *
 * Chrome memakai ratusan MB per instance. Sepuluh orang menekan "Unduh PDF" bersamaan
 * pada VPS 8 GB yang juga menjalankan basis data penagihan adalah cara yang rapi untuk
 * kehabisan memori — antrean ini menukar kecepatan dengan tidak pernah tumbang.
 */
let antrean: Promise<unknown> = Promise.resolve();
function berurutan<T>(tugas: () => Promise<T>): Promise<T> {
  const berikut = antrean.then(tugas, tugas);
  antrean = berikut.catch(() => undefined);
  return berikut;
}

export async function cetakPdf(path: string, sessionId: string): Promise<ArrayBuffer> {
  const executablePath = chromePath();
  if (!executablePath) throw new Error('Ekspor PDF belum aktif: Chrome tidak ditemukan di server');

  return berurutan(async () => {
    const { default: puppeteer } = await import('puppeteer-core');
    const browser = await puppeteer.launch({
      executablePath,
      headless: true,
      // Sandbox Chrome butuh user namespace tanpa hak khusus, yang dimatikan Ubuntu 24.04
      // secara bawaan. Yang dirender di sini hanya halaman milik aplikasi ini sendiri,
      // bukan halaman asing, sehingga sandbox bukan lapisan yang kita andalkan.
      args: ARGS_CHROME,
      env: lingkunganChrome(),
      timeout: 30_000,
    });
    try {
      const page = await browser.newPage();
      const basis = basisInternal();
      await browser.setCookie({
        name: SESSION_COOKIE,
        value: sessionId,
        domain: new URL(basis).hostname,
        path: '/',
        httpOnly: true,
      });
      const respons = await page.goto(`${basis}${path}`, { waitUntil: 'networkidle0', timeout: 30_000 });
      if (!respons || !respons.ok()) throw new Error(`Halaman cetak tidak bisa dibuka (${respons?.status() ?? 'tanpa respons'})`);
      // preferCSSPageSize membuat @page milik lembar cetak yang menentukan ukuran dan
      // margin — bukan nilai bawaan puppeteer. Tanpa itu margin terhitung dua kali.
      const hasil = await page.pdf({ printBackground: true, preferCSSPageSize: true, timeout: 45_000 });
      // Disalin menjadi ArrayBuffer lepas: Uint8Array milik puppeteer menunjuk ke buffer
      // yang lebih besar dan bisa dipakai ulang setelah browser ditutup.
      return hasil.buffer.slice(hasil.byteOffset, hasil.byteOffset + hasil.byteLength) as ArrayBuffer;
    } finally {
      await browser.close().catch(() => undefined);
    }
  });
}

/** Nama berkas yang aman dipakai di header Content-Disposition. */
export const namaBerkas = (jenis: string, nomor: string) =>
  `${jenis}-${String(nomor).replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`.replace(/-+/g, '-');
