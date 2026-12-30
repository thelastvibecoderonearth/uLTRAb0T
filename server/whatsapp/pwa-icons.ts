import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type 0 (None)
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), rowStart + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = zlib.deflateSync(raw, { level: 6 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function roundedBoxSdf(px: number, py: number, cx: number, cy: number, hw: number, hh: number, r: number): number {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - r;
}

function ellipseSdf(px: number, py: number, cx: number, cy: number, rx: number, ry: number): number {
  const nx = (px - cx) / rx;
  const ny = (py - cy) / ry;
  const d = Math.hypot(nx, ny);
  return (d - 1) * Math.min(rx, ry);
}

function triangleSdf(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): number {
  const edges = [
    [ax, ay, bx, by],
    [bx, by, cx, cy],
    [cx, cy, ax, ay],
  ];
  let minDist = Infinity;
  let sign = 1;
  let insideCount = 0;

  for (const [x1, y1, x2, y2] of edges) {
    const ex = x2 - x1;
    const ey = y2 - y1;
    const wx = px - x1;
    const wy = py - y1;
    const lenSq = ex * ex + ey * ey;
    const t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / lenSq));
    const dx = wx - ex * t;
    const dy = wy - ey * t;
    minDist = Math.min(minDist, Math.hypot(dx, dy));

    if ((y1 <= py && y2 > py) || (y2 <= py && y1 > py)) {
      const intersectX = x1 + ((py - y1) * ex) / ey;
      if (px < intersectX) insideCount++;
    }
  }
  if (insideCount % 2 === 1) sign = -1;
  return sign * minDist;
}

function renderBotIconPng(size: number, options: { maskable: boolean; opaqueBackground: boolean }): Buffer {
  const rgba = new Uint8Array(size * size * 4);
  const aa = 1.2 / size;
  const scale = options.maskable ? 0.68 : 1.0;

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size;

      // Background card alpha
      let bgAlpha = 1;
      if (!options.opaqueBackground && !options.maskable) {
        const cardDist = roundedBoxSdf(nx, ny, 0.5, 0.5, 0.5, 0.5, 112 / 512);
        bgAlpha = 1 - smoothstep(-aa, aa, cardDist);
      }

      // Subtle emerald glow at top-center
      const glowDist = Math.hypot(nx - 0.5, ny - 0.25);
      const glow = Math.max(0, 1 - glowDist / 0.7) * 0.14;
      let r = 8 + glow * 0;
      let g = 13 + glow * 230;
      let b = 10 + glow * 118;

      // Map pixel into icon space centered at (0.5, 0.5)
      const ix = 0.5 + (nx - 0.5) / scale;
      const iy = 0.5 + (ny - 0.5) / scale;

      const bubbleDist = Math.min(
        ellipseSdf(ix, iy, 0.5, 242 / 512, 170 / 512, 150 / 512),
        triangleSdf(ix, iy, 120 / 512, 326 / 512, 99 / 512, 423 / 512, 202 / 512, 384 / 512)
      );
      const bubbleMask = 1 - smoothstep(-aa / scale, aa / scale, bubbleDist);

      const dotRadius = 16 / 512;
      const dot1 = Math.hypot(ix - 195 / 512, iy - 242 / 512) - dotRadius;
      const dot2 = Math.hypot(ix - 256 / 512, iy - 242 / 512) - dotRadius;
      const dot3 = Math.hypot(ix - 317 / 512, iy - 242 / 512) - dotRadius;
      const dotsDist = Math.min(dot1, dot2, dot3);
      const dotsMask = 1 - smoothstep(-aa / scale, aa / scale, dotsDist);

      // Composite bubble (#00e676)
      r = r * (1 - bubbleMask) + 0 * bubbleMask;
      g = g * (1 - bubbleMask) + 230 * bubbleMask;
      b = b * (1 - bubbleMask) + 118 * bubbleMask;

      // Composite dots (#080d0a)
      r = r * (1 - dotsMask) + 8 * dotsMask;
      g = g * (1 - dotsMask) + 13 * dotsMask;
      b = b * (1 - dotsMask) + 10 * dotsMask;

      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(r);
      rgba[idx + 1] = Math.round(g);
      rgba[idx + 2] = Math.round(b);
      rgba[idx + 3] = Math.round(bgAlpha * 255);
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

let cachedIcons: {
  icon192: Buffer;
  icon512: Buffer;
  maskable512: Buffer;
  apple180: Buffer;
} | null = null;

export function getPwaIcons() {
  if (!cachedIcons) {
    cachedIcons = {
      icon192: renderBotIconPng(192, { maskable: false, opaqueBackground: false }),
      icon512: renderBotIconPng(512, { maskable: false, opaqueBackground: false }),
      maskable512: renderBotIconPng(512, { maskable: true, opaqueBackground: true }),
      apple180: renderBotIconPng(180, { maskable: false, opaqueBackground: true }),
    };
  }
  return cachedIcons;
}
