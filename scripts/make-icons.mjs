#!/usr/bin/env node
// AI Website Modifier — dependency-free icon generator (node >= 18).
// Renders the violet→fuchsia gradient "A" mark at 16/32/48/128px into
// src/assets/icons/. Pure JS PNG writer (zlib deflate, CRC32) — no native
// deps, no canvas, reproducible bytes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'src', 'assets', 'icons');

const TOP = [124, 62, 214]; // violet-600-ish
const BOTTOM = [192, 38, 211]; // fuchsia-600-ish

// 7x9 pixel "A" glyph (1 = ink).
const GLYPH_A = [
  '..###..',
  '.#...#.',
  '#.....#',
  '#.....#',
  '#######',
  '#.....#',
  '#.....#',
  '#.....#',
  '#.....#',
];

function crc32(bytes) {
  let table = crc32.table;
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    crc32.table = table;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderIcon(size) {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const radius = Math.round(size * 0.22);
  const gw = GLYPH_A[0].length;
  const gh = GLYPH_A.length;
  const scale = Math.max(1, Math.floor((size * 0.62) / gw));
  const inkW = gw * scale;
  const inkH = gh * scale;
  const ox = Math.floor((size - inkW) / 2);
  const oy = Math.floor((size - inkH) / 2);
  const inGlyph = (x, y) => {
    const gx = Math.floor((x - ox) / scale);
    const gy = Math.floor((y - oy) / scale);
    if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) return false;
    return GLYPH_A[gy][gx] === '#';
  };
  const cornerAlpha = (x, y) => {
    // Rounded-rectangle mask with 1px antialiased edge.
    const corners = [
      [radius, radius],
      [size - 1 - radius, radius],
      [radius, size - 1 - radius],
      [size - 1 - radius, size - 1 - radius],
    ];
    for (const [cx, cy] of corners) {
      const dx = x - cx;
      const dy = y - cy;
      if (Math.abs(dx) <= radius && Math.abs(dy) <= radius) {
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > radius + 0.5) return 0;
        if (d > radius - 0.5) return Math.round(255 * (radius + 0.5 - d));
      }
    }
    return 255;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const t = size <= 1 ? 0 : (x + y) / (2 * (size - 1));
      const ink = inGlyph(x, y);
      rgba[i] = ink ? 255 : Math.round(TOP[0] + (BOTTOM[0] - TOP[0]) * t);
      rgba[i + 1] = ink ? 255 : Math.round(TOP[1] + (BOTTOM[1] - TOP[1]) * t);
      rgba[i + 2] = ink ? 255 : Math.round(TOP[2] + (BOTTOM[2] - TOP[2]) * t);
      rgba[i + 3] = cornerAlpha(x, y);
    }
  }
  return encodePng(size, size, rgba);
}

mkdirSync(OUT, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const file = path.join(OUT, `icon${size}.png`);
  writeFileSync(file, renderIcon(size));
  console.log(`icon: ${path.relative(ROOT, file)}`);
}
console.log('done.');
