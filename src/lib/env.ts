import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Memuat file .env ke process.env saat proses start.
 * Astro/Vite hanya menyediakan nilai .env lewat import.meta.env (yang ikut ter-inline
 * ke bundle saat build), sedangkan kredensial harus dibaca saat runtime. Loader kecil
 * ini membuat `npm run dev` dan `npm start` membaca sumber yang sama tanpa dependensi
 * tambahan, dan tidak pernah menimpa variabel yang sudah diset di environment asli.
 */
function loadEnvFile(file = '.env') {
  const path = join(process.cwd(), file);
  if (!existsSync(path)) return;
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

let loaded = false;
if (!loaded) { loadEnvFile(); loaded = true; }

export const env = (key: string, fallback = '') => process.env[key] ?? fallback;
