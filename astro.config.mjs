import { defineConfig } from 'astro/config';
import node from '@astrojs/node';
import react from '@astrojs/react';
import { existsSync, readFileSync } from 'node:fs';

/**
 * Host yang boleh dipercaya oleh server SSR.
 *
 * Sejak Astro 5.14 header Host diabaikan bila `security.allowedDomains` kosong, dan
 * `Astro.url` jatuh menjadi `http://localhost` tanpa port. Akibatnya pemeriksaan CSRF
 * menolak SEMUA submit form di server hasil build dengan
 * "Cross-site POST form submissions are forbidden", meski permintaannya sah.
 * Daftar di bawah membuat host lokal dan host produksi (dari APP_URL) dipercaya.
 *
 * Catatan: nilai ini ikut ter-bake saat `npm run build`, jadi set APP_URL SEBELUM build
 * ketika aplikasi dipindahkan ke domain lain.
 */
function readAppUrl() {
  if (process.env.APP_URL) return process.env.APP_URL;
  if (!existsSync('.env')) return '';
  const line = readFileSync('.env', 'utf8').split(/\r?\n/).find((l) => l.trim().startsWith('APP_URL='));
  return line ? line.slice(line.indexOf('=') + 1).trim() : '';
}

const allowedDomains = [
  { hostname: 'localhost', protocol: 'http' },
  { hostname: '127.0.0.1', protocol: 'http' },
];

const appUrl = readAppUrl();
if (appUrl) {
  try {
    const parsed = new URL(appUrl);
    allowedDomains.push({
      hostname: parsed.hostname,
      protocol: parsed.protocol.replace(':', ''),
      ...(parsed.port ? { port: parsed.port } : {}),
    });
  } catch {
    console.warn(`[invoiceku] APP_URL "${appUrl}" bukan URL yang valid, diabaikan.`);
  }
}

// Subdomain portal karyawan (src/lib/portal.ts): staff.<host> dan absen.<host> dari aplikasi
// yang sama. Tanpa ini, Host-nya diabaikan dan setiap form di portal ditolak sebagai lintas situs.
for (const dasar of [...allowedDomains]) {
  if (dasar.hostname === '127.0.0.1') continue;
  for (const portal of ['staff', 'absen']) allowedDomains.push({ ...dasar, hostname: portal + '.' + dasar.hostname });
}

export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  integrations: [react()],
  security: {
    checkOrigin: true,
    allowedDomains,
  },
});
