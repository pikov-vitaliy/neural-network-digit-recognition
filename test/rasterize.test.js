import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import './support/shared-imports.js';

const { rasterize } = await import('../public/js/rasterize.js');
const { readPicture } = await import('../src/shared/upload.js');
const { readManifest } = await import('../public/js/dataset.js');

/** A canvas that copies the nearest point, as a browser does when smoothing is off. It keeps what was asked of it. */
function fakeCanvases(t) {
  const canvases = [];
  const context = (canvas) => ({
    drawImage(bitmap, left, top, width, height) {
      assert.deepEqual([left, top, width, height], [0, 0, canvas.width, canvas.height]);
      this.data = new Uint8ClampedArray(width * height * 4);
      for (let index = 0; index < width * height; index += 1) {
        const x = Math.floor((index % width + 0.5) * bitmap.width / width);
        const y = Math.floor((Math.floor(index / width) + 0.5) * bitmap.height / height);
        const from = (y * bitmap.width + x) * 4;
        this.data.set(bitmap.rgba.subarray(from, from + 4), index * 4);
      }
    },
    getImageData(left, top, width, height) {
      assert.deepEqual([left, top, width, height], [0, 0, canvas.width, canvas.height]);
      return { data: this.data };
    },
  });
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = { getContext() { return (this.context ??= context(this)); } };
      canvases.push(canvas);
      return canvas;
    },
  };
  t.after(() => { delete globalThis.document; });
  return canvases;
}

const blank = (width, height) => ({ width, height, rgba: new Uint8ClampedArray(width * height * 4).fill(255) });

/** The points of a grey 8-bit PNG without row filters: the only kind the set has. */
function decodeGrayPng(file) {
  const parts = [];
  for (let at = 8; at < file.length;) {
    const length = file.readUInt32BE(at);
    if (file.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(file.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const [width, height] = [file.readUInt32BE(16), file.readUInt32BE(20)];
  assert.deepEqual([...file.subarray(24, 26)], [8, 0], 'eight bits, grey');
  const lines = inflateSync(Buffer.concat(parts));
  const bitmap = blank(width, height);
  for (let y = 0; y < height; y += 1) {
    assert.equal(lines[y * (width + 1)], 0, 'no row filter');
    for (let x = 0; x < width; x += 1) bitmap.rgba.fill(lines[y * (width + 1) + x + 1], (y * width + x) * 4, (y * width + x) * 4 + 3);
  }
  return bitmap;
}

test('every file of the set, opened as a picture, gives exactly the input of the example', async (t) => {
  fakeCanvases(t);
  const root = new URL('../public/', import.meta.url);
  const samples = readManifest(JSON.parse(await readFile(new URL('samples/manifest.json', root), 'utf8')));
  assert.equal(samples.length, 100);
  for (const { id, file, input } of samples) {
    const { rgba, width, height } = rasterize(decodeGrayPng(await readFile(new URL(file, root))));
    assert.deepEqual([width, height], [16, 16], id);
    assert.deepEqual(readPicture(rgba, width, height).pixels, input, id);
  }
});

test('a half-transparent digit of 16×16 is enlarged and read like any other picture', (t) => {
  fakeCanvases(t);
  // A seven: the bar in rows 2–3, the leg in columns 9–10 down to row 13.
  const isInk = (x, y) => (y >= 2 && y < 4 && x >= 4 && x < 11) || (x >= 9 && x < 11 && y >= 4 && y < 14);
  for (const colour of [0, 255]) {
    const bitmap = blank(16, 16);
    for (let index = 0; index < 256; index += 1) {
      const alpha = isInk(index % 16, Math.floor(index / 16)) ? 30 : 0;
      bitmap.rgba.set([colour, colour, colour, alpha], index * 4);
    }
    const { rgba, width, height } = rasterize(bitmap);
    assert.deepEqual([width, height], [64, 64]);
    const { pixels, ink } = readPicture(rgba, width, height);
    assert.equal(ink.length, 4096);
    // The digit is 7×12 cells, so it keeps its size; the centre of its mass decides where it stands.
    const cells = [...pixels].flatMap((value, index) => (value > 0.5 ? [[index % 16, Math.floor(index / 16)]] : []));
    const [left, top] = [Math.min(...cells.map(([x]) => x)), Math.min(...cells.map(([, y]) => y))];
    const drawn = cells.map(([x, y]) => `${x - left},${y - top}`).sort();
    const expected = Array.from({ length: 256 }, (_, index) => [index % 16, Math.floor(index / 16)])
      .filter(([x, y]) => isInk(x, y)).map(([x, y]) => `${x - 4},${y - 2}`).sort();
    assert.equal(expected.length, 34);
    assert.deepEqual(drawn, expected);
  }
});

test('a large photo is reduced smoothly, a tiny icon is enlarged without blur, the rest keeps its size', (t) => {
  const canvases = fakeCanvases(t);
  for (const [from, to, smoothing] of [
    [[1280, 960], [640, 480], true], [[641, 10], [640, 10], true], [[10, 2000], [3, 640], true], [[4000, 1], [640, 1], true],
    [[640, 480], [640, 480], false], [[64, 20], [64, 20], false], [[16, 64], [16, 64], false],
    [[63, 20], [126, 40], false], [[16, 17], [64, 68], false], [[17, 16], [68, 64], false], [[16, 8], [64, 32], false], [[1, 1], [64, 64], false],
    [[16, 16], [16, 16], false],
  ]) {
    const { rgba, width, height } = rasterize(blank(...from));
    const name = `${from.join('×')}`;
    assert.deepEqual([width, height], to, name);
    assert.equal(rgba.length, width * height * 4, name);
    const { context } = canvases.at(-1);
    assert.equal(context.imageSmoothingEnabled, smoothing, name);
    assert.equal(context.imageSmoothingQuality, 'high', name);
  }
});
