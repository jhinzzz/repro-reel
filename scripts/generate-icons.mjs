import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { resolve } from "node:path";

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0))
  ]);
}

function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const r = size * 0.22;
  const cx = size / 2;
  const cy = size / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;

      // Rounded square SDF
      const dx = Math.max(Math.abs(px - cx) - (size / 2 - r), 0);
      const dy = Math.max(Math.abs(py - cy) - (size / 2 - r), 0);
      const distCorner = Math.hypot(dx, dy);

      let alpha = 0;
      if (distCorner <= r - 0.5) alpha = 255;
      else if (distCorner <= r + 0.5) alpha = Math.round((r + 0.5 - distCorner) * 255);

      const idx = (y * size + x) * 4;
      if (alpha === 0) {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
        continue;
      }

      // Gradient background: deep slate-blue -> vibrant royal blue
      const t = (x + y) / (2 * size);
      let cr = Math.round(15 + t * (37 - 15));
      let cg = Math.round(23 + t * (99 - 23));
      let cb = Math.round(42 + t * (235 - 42));

      // Draw crisp white camera viewfinder / lens emblem
      const dCenter = Math.hypot(px - cx, py - cy);
      const outerRing = size * 0.28;
      const ringThick = Math.max(1.4, size * 0.065);
      const innerDot = size * 0.11;

      if (Math.abs(dCenter - outerRing) <= ringThick / 2) {
        cr = 248;
        cg = 250;
        cb = 252;
      } else if (dCenter <= innerDot) {
        // Cyan accent core
        cr = 56;
        cg = 189;
        cb = 248;
      }

      // Small corner bracket indicators
      const m = size * 0.16;
      const bLen = size * 0.12;
      const bThick = Math.max(1.2, size * 0.05);
      const nearLeft = px >= m && px <= m + bThick;
      const nearRight = px >= size - m - bThick && px <= size - m;
      const nearTop = py >= m && py <= m + bThick;
      const nearBottom = py >= size - m - bThick && py <= size - m;
      const inHorizCorner = (px >= m && px <= m + bLen) || (px >= size - m - bLen && px <= size - m);
      const inVertCorner = (py >= m && py <= m + bLen) || (py >= size - m - bLen && py <= size - m);

      if (
        ((nearTop || nearBottom) && inHorizCorner) ||
        ((nearLeft || nearRight) && inVertCorner)
      ) {
        cr = 224;
        cg = 242;
        cb = 254;
      }

      buf[idx] = cr;
      buf[idx + 1] = cg;
      buf[idx + 2] = cb;
      buf[idx + 3] = alpha;
    }
  }
  return buf;
}

export function generateIcons(outDir) {
  mkdirSync(outDir, { recursive: true });
  for (const size of [16, 32, 48, 128]) {
    const png = encodePng(size, size, renderIconRgba(size));
    writeFileSync(resolve(outDir, `icon${size}.png`), png);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const target = resolve(process.cwd(), "public/icons");
  generateIcons(target);
  console.log(`Generated PNG icons in ${target}`);
}
