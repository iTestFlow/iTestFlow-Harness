import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export type Box = {x: number; y: number; width: number; height: number};

/** Draw on a copy so a decoder, font, or renderer failure can fall back to the original PNG. */
export function annotateScreenshot(bytes: Buffer, caption: string, configFile: string | undefined, boxes: Box[] = [], label = ''): Buffer {
  // Decoding and drawing allocate several full-size pixel buffers in each worker.
  if (bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16_000_000) return bytes;
  const load = createRequire(resolve(configFile || 'package.json'));
  const {PNG}: typeof import('pngjs') = load('pngjs');
  const {createCanvas, ImageData}: typeof import('@napi-rs/canvas') = load('@napi-rs/canvas');
  const png = PNG.sync.read(bytes);
  const font = '16px sans-serif';
  const measure = createCanvas(1, 1).getContext('2d');
  measure.font = font;
  let remaining = caption.replace(/\s+/g, ' ').trim().slice(0, 600);
  const lines: string[] = [];
  const maxWidth = Math.max(1, png.width - 16);
  while (remaining && lines.length < 3) {
    let end = remaining.length;
    while (end > 1 && measure.measureText(remaining.slice(0, end)).width > maxWidth) end--;
    if (end < remaining.length) {
      const space = remaining.lastIndexOf(' ', end);
      if (space > 0) end = space;
    }
    lines.push(remaining.slice(0, end));
    remaining = remaining.slice(end).trimStart();
  }
  if (remaining) lines[lines.length - 1] += '…';
  const canvas = createCanvas(png.width, png.height + 16 + lines.length * 20);
  const ctx = canvas.getContext('2d');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(png.data), png.width, png.height), 0, 0);
  ctx.strokeStyle = '#c51624';
  ctx.lineWidth = 2;
  for (const box of boxes) ctx.strokeRect(box.x, box.y, box.width, box.height);
  ctx.font = font;
  if (boxes.length && label) {
    const width = Math.min(png.width, ctx.measureText(label).width + 8);
    const x = Math.max(0, Math.min(boxes[0].x, png.width - width));
    const y = Math.max(0, boxes[0].y - 21);
    ctx.fillStyle = '#a91120';
    ctx.fillRect(x, y, width, 21);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, x + 4, y + 16);
  }
  ctx.fillStyle = '#232323';
  ctx.fillRect(0, png.height, png.width, canvas.height - png.height);
  ctx.fillStyle = '#fff';
  lines.forEach((line, index) => ctx.fillText(line, 8, png.height + 22 + 20 * index, maxWidth));
  return canvas.toBuffer('image/png');
}
