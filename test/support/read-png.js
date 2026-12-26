import { inflateSync } from 'node:zlib';

/** The pixels of an 8-bit grey PNG without interlacing, read by the specification and not by the encoder of the project. */
export function readPng(file) {
  if (file.subarray(0, 8).toString('latin1') !== '\x89PNG\r\n\x1a\n') throw new Error('Not a PNG');
  const data = [];
  let header;
  for (let at = 8; at < file.length; at += file.readUInt32BE(at) + 12) {
    const type = file.toString('latin1', at + 4, at + 8);
    const body = file.subarray(at + 8, at + 8 + file.readUInt32BE(at));
    if (type === 'IHDR') header = body;
    if (type === 'IDAT') data.push(body);
  }
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  // Depth, colour type, compression, filter method, interlacing.
  if (header.subarray(8).toString('hex') !== '0800000000') throw new Error(`Another kind of PNG: ${header.toString('hex')}`);
  const lines = inflateSync(Buffer.concat(data));
  if (lines.length !== height * (width + 1)) throw new Error(`${lines.length} bytes instead of ${height * (width + 1)}`);
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const filter = lines[y * (width + 1)];
    if (filter > 4) throw new Error(`No such filter: ${filter}`);
    for (let x = 0; x < width; x += 1) {
      const left = x ? pixels[y * width + x - 1] : 0;
      const up = y ? pixels[(y - 1) * width + x] : 0;
      const corner = x && y ? pixels[(y - 1) * width + x - 1] : 0;
      const guess = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter];
      pixels[y * width + x] = lines[y * (width + 1) + 1 + x] + guess;
    }
  }
  return { width, height, pixels };
}

function paeth(left, up, corner) {
  const estimate = left + up - corner;
  const [toLeft, toUp, toCorner] = [left, up, corner].map((value) => Math.abs(estimate - value));
  if (toLeft <= toUp && toLeft <= toCorner) return left;
  return toUp <= toCorner ? up : corner;
}
