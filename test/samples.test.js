import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { dilatePixels, generateDataset } from '../scripts/generate-samples.js';
import { encodePng } from '../src/shared/png.js';
import { readPng } from './support/read-png.js';

const dataset = generateDataset();
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('dataset contains exactly 100 deterministic samples, ten for every digit', async () => {
  assert.equal(dataset.length, 100);
  for (let label = 0; label <= 9; label += 1) {
    const examples = dataset.filter((sample) => sample.label === label);
    assert.equal(examples.length, 10);
    assert.equal(examples.filter((sample) => sample.split === 'train').length, 8);
    assert.equal(examples.filter((sample) => sample.split === 'validation').length, 2);
  }
  assert.equal(hash(dataset[0].pixels), hash(generateDataset()[0].pixels));
  assert.equal(new Set(dataset.map((sample) => hash(sample.pixels))).size, 100);
  for (const sample of dataset) {
    assert.equal(sample.pixels.length, 256);
    assert.ok(sample.pixels.some((value) => value > 200), `${sample.id} is empty`);
    assert.match(sample.file, /^samples\/digit-[0-9]-[0-9]{2}\.png$/);
  }
  const manifest = JSON.parse(await readFile(new URL('../public/samples/manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual([Object.keys(manifest), manifest.imageSize, manifest.seed], [['imageSize', 'seed', 'samples'], 16, 20261114]);
  assert.equal(manifest.samples.length, 100);
  manifest.samples.forEach((sample, index) => {
    assert.deepEqual(sample, { ...dataset[index], pixels: Buffer.from(dataset[index].pixels).toString('base64') });
  });
  for (const field of ['id', 'file']) assert.equal(new Set(manifest.samples.map((sample) => sample[field])).size, 100, field);
});

test('every picture in the folder shows the pixels of its example', async () => {
  const names = (await readdir(new URL('../public/samples/', import.meta.url))).filter((name) => name.endsWith('.png'));
  assert.deepEqual(names.map((name) => `samples/${name}`).sort(), dataset.map((sample) => sample.file).sort());
  for (const sample of dataset) {
    const stored = readPng(await readFile(new URL(`../public/${sample.file}`, import.meta.url)));
    assert.deepEqual([stored.width, stored.height], [16, 16], sample.file);
    assert.deepEqual(stored.pixels, sample.pixels, sample.file);
  }
});

test('the reader of pictures knows every filter of a PNG line', () => {
  // The same line 10 20 60 five times over, written by hand with each filter of the specification.
  const lines = [
    [0, 10, 20, 60],
    [1, 10, 10, 40],
    [2, 0, 0, 0],
    [3, 5, 5, 20],
    [4, 0, 0, 0],
    // 4 200 0 below 10 20 60: the differences go through 256; the guess is the upper value, the corner and the left one.
    [4, 250, 190, 56],
  ];
  const part = (type, body) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    return [length, Buffer.from(type), body, Buffer.alloc(4)];
  };
  const picture = (header, data) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), ...part('IHDR', header),
    ...part('IDAT', data.subarray(0, 5)), ...part('IDAT', data.subarray(5)), ...part('IEND', Buffer.alloc(0))]);
  const header = Buffer.from([0, 0, 0, 3, 0, 0, 0, 6, 8, 0, 0, 0, 0]);
  const { width, height, pixels } = readPng(picture(header, deflateSync(Buffer.from(lines.flat()))));
  assert.deepEqual([width, height], [3, 6]);
  assert.deepEqual(Array.from(pixels), [...Array(5).fill([10, 20, 60]).flat(), 4, 200, 0]);

  const coloured = Buffer.from(header);
  coloured[9] = 2;
  assert.throws(() => readPng(picture(coloured, deflateSync(Buffer.from(lines.flat())))), /Another kind of PNG/);
  assert.throws(() => readPng(picture(header, deflateSync(Buffer.from(lines.flat().slice(1))))), /23 bytes instead of 24/);
});

test('thickness expands bright glyph marks without changing dimensions', () => {
  const source = new Float32Array(25);
  source[12] = 0.75;
  const expanded = dilatePixels(source, 5, 1);
  assert.equal(expanded.length, 25);
  assert.equal(expanded[12], 0.75);
  for (const index of [6, 7, 8, 11, 13, 16, 17, 18]) assert.equal(expanded[index], 0.75);
  assert.equal(expanded[0], 0);
  assert.deepEqual(dilatePixels(source, 5, 0), source);
});

test('encoded PNG files have a valid signature and 16×16 IHDR', async () => {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const sample of dataset) {
    const encoded = encodePng(sample.pixels);
    assert.ok(encoded.subarray(0, 8).equals(signature));
    assert.equal(encoded.readUInt32BE(16), 16);
    assert.equal(encoded.readUInt32BE(20), 16);
    assert.equal(encoded[24], 8);
    assert.equal(encoded[25], 0);
    const stored = await readFile(new URL(`../public/${sample.file}`, import.meta.url));
    assert.ok(stored.subarray(0, 8).equals(signature));
    assert.equal(stored.readUInt32BE(16), 16);
    assert.equal(stored.readUInt32BE(20), 16);
  }
});
