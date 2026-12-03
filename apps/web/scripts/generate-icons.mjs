// Иконки PWA из логотипа приложения (AppHeader): квадрат с градиентом accent → sky под 135°
// и скруглением radius-segment (7 px при стороне 24 px). Цвета берутся из токенов темы
// (src/styles/index.css), поэтому иконки не расходятся с интерфейсом.
//
// Запуск: node scripts/generate-icons.mjs (из apps/web). Результат — public/icons/*.png.
// Зависимостей нет: PNG собирается вручную (zlib из Node).

import { Buffer } from 'node:buffer';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { deflateSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(resolve(root, 'src/styles/index.css'), 'utf8');

function token(name) {
  const match = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!match) throw new Error(`Токен --${name} не найден или не в формате #rrggbb`);
  const hex = match[1];
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
}

const from = token('color-accent');
const to = token('color-sky');
const radiusPx = Number(css.match(/--radius-segment:\s*(\d+)px/)?.[1] ?? 7);
// Логотип в шапке — 24 px (size-6)
const RADIUS_RATIO = radiusPx / 24;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** Покрытие пикселя скруглённым квадратом (4×4 подвыборки — сглаженный край) */
function coverage(x, y, size, radius) {
  if (radius === 0) return 1;
  let inside = 0;
  for (let sy = 0; sy < 4; sy += 1) {
    for (let sx = 0; sx < 4; sx += 1) {
      const px = x + (sx + 0.5) / 4;
      const py = y + (sy + 0.5) / 4;
      const cx = Math.min(Math.max(px, radius), size - radius);
      const cy = Math.min(Math.max(py, radius), size - radius);
      if ((px - cx) ** 2 + (py - cy) ** 2 <= radius ** 2) inside += 1;
    }
  }
  return inside / 16;
}

function png(size, { maskable }) {
  const radius = maskable ? 0 : size * RADIUS_RATIO;
  const rows = [];
  for (let y = 0; y < size; y += 1) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x += 1) {
      // 135°: от левого верхнего угла к правому нижнему
      const t = (x + y) / (2 * (size - 1));
      const i = 1 + x * 4;
      for (let c = 0; c < 3; c += 1) row[i + c] = Math.round(from[c] + (to[c] - from[c]) * t);
      row[i + 3] = Math.round(255 * coverage(x, y, size, radius));
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // 8 бит на канал
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = resolve(root, 'public/icons');
mkdirSync(out, { recursive: true });
for (const size of [192, 512]) {
  writeFileSync(resolve(out, `icon-${size}.png`), png(size, { maskable: false }));
  writeFileSync(resolve(out, `icon-maskable-${size}.png`), png(size, { maskable: true }));
}
process.stdout.write(`Иконки записаны в ${out}\n`);
