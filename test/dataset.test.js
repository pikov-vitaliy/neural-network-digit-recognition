import './support/shared-imports.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareGalleryPixels } from '../src/shared/image.js';

const { loadDataset, readManifest } = await import('../public/js/dataset.js');
const { LabError } = await import('../public/js/lab-error.js');

const text = readFileSync(new URL('../public/samples/manifest.json', import.meta.url), 'utf8');
/** The real manifest, changed by the test. */
const manifest = (change = () => {}) => {
  const value = JSON.parse(text);
  change(value);
  return value;
};
const withSample = (fields) => manifest(({ samples }) => Object.assign(samples[57], fields));
const base64 = (length) => Buffer.alloc(length, 200).toString('base64');

test('an error carries its code, its values and its cause', () => {
  const cause = new Error('disk');
  const error = new LabError('fileTooLarge', { cause, limit: 5 });
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'LabError');
  assert.equal(error.code, 'fileTooLarge');
  assert.deepEqual(error.params, { limit: 5 }, 'the cause is not a value for the text');
  assert.equal(error.message, 'fileTooLarge {"limit":5}');
  assert.equal(error.cause, cause);

  const plain = new LabError('busy');
  assert.equal(plain.message, 'busy');
  assert.deepEqual(plain.params, {});
  assert.equal('cause' in plain, false);
});

test('all hundred examples are ready for the networks', () => {
  const source = manifest();
  const samples = readManifest(source);
  assert.equal(samples.length, 100);
  samples.forEach((sample, index) => {
    const { id, label, split, variant, file, pixels } = source.samples[index];
    assert.deepEqual([sample.id, sample.label, sample.split, sample.variant, sample.file], [id, label, split, variant, file]);
    const bytes = Buffer.from(pixels, 'base64');
    assert.deepEqual(Array.from(sample.bytes), Array.from(bytes), id);
    assert.deepEqual(sample.input, prepareGalleryPixels(bytes), id);
  });
});

test('a damaged set is refused as a whole', () => {
  const damaged = [
    ['nothing', undefined], ['null', null], ['another size', manifest((value) => { value.imageSize = 28; })],
    ['no list', manifest((value) => { delete value.samples; })],
    ['99 examples', manifest((value) => { value.samples.pop(); })],
    ['101 examples', manifest((value) => { value.samples.push(value.samples[0]); })],
    ['255 pixels', withSample({ pixels: base64(255) })], ['257 pixels', withSample({ pixels: base64(257) })],
    ['label 10', withSample({ label: 10 })], ['label -1', withSample({ label: -1 })],
    ['label as text', withSample({ label: '5' })], ['label 1.5', withSample({ label: 1.5 })],
    ['another split', withSample({ split: 'test' })],
    // Beside the full hundred: the numbers in both parts are right.
    ...['test', 'toString'].map((split) => [`one more example in "${split}"`, manifest(({ samples }) => { samples.push({ ...samples[0], id: 'extra', split }); })]),
    // A list of one name turns into this very name as soon as something treats it as a text.
    ...['train', 'validation'].map((split) => [`one more example with the split in a list: ${split}`, manifest(({ samples }) => { samples.push({ ...samples[58], id: 'extra', split: [split] }); })]),
    ['a null instead of an example', manifest(({ samples }) => { samples[57] = null; })],
    ['a number instead of an example', manifest(({ samples }) => { samples[57] = 5; })],
    ['not base64', withSample({ pixels: '*'.repeat(344) })], ['pixels null', withSample({ pixels: null })],
    // atob() turns a list of one text into this text.
    ['pixels as a list', manifest(({ samples }) => { samples[57].pixels = [samples[57].pixels]; })],
    ['an empty id', withSample({ id: '' })], ['id as a number', withSample({ id: 57 })],
    ['an empty file', withSample({ file: '' })], ['file null', withSample({ file: null })], ['variant as text', withSample({ variant: '7' })],
    ...['id', 'label', 'split', 'variant', 'file', 'pixels'].map((field) => [`no ${field}`, manifest(({ samples }) => { delete samples[57][field]; })]),
  ];
  for (const [name, value] of damaged) {
    assert.throws(() => readManifest(value), (error) => error instanceof LabError && error.code === 'examplesDamaged', name);
  }
  assert.throws(() => readManifest(withSample({ label: 10 })), (error) => error.params.id === manifest().samples[57].id, 'the example is named');
  assert.equal(readManifest(withSample({ label: 5, split: 'train', pixels: base64(256) })).length, 100, 'the same places with good values pass');
});

test('a set where training and checking are mixed up is refused', () => {
  // Every example here is sound by itself. In each ten the numbers 8 and 9 are held out.
  const copy = (samples, from, to) => { samples[to].pixels = samples[from].pixels; };
  const damaged = {
    'an id twice': (samples) => { samples[57].id = samples[12].id; },
    'nine sixes and eleven fives': (samples) => { samples[60].label = 5; },
    'seven to train on and three to check': (samples) => { samples[50].split = 'validation'; },
    'nine to train on and one to check': (samples) => { samples[58].split = 'train'; },
    'the halves balance only over the whole set': (samples) => { samples[50].split = 'validation'; samples[68].split = 'train'; },
    'one drawing in both parts': (samples) => copy(samples, 58, 50),
    'one drawing in both parts under another digit': (samples) => copy(samples, 58, 0),
    'one drawing in both parts, the last example': (samples) => copy(samples, 97, 99),
    'one drawing in both parts apart from a faint speck that the networks never see': (samples) => {
      const bytes = Buffer.from(samples[58].pixels, 'base64');
      const drawing = prepareGalleryPixels(bytes);
      bytes[0] = bytes[0] === 1 ? 2 : 1;
      assert.deepEqual(prepareGalleryPixels(bytes), drawing);
      samples[50].pixels = bytes.toString('base64');
    },
  };
  for (const [name, damage] of Object.entries(damaged)) {
    const value = manifest(({ samples }) => damage(samples));
    assert.throws(() => readManifest(value), (error) => error instanceof LabError && error.code === 'examplesDamaged', name);
  }
  assert.equal(readManifest(manifest(({ samples }) => { samples.reverse(); })).length, 100, 'the order does not matter');
  assert.equal(readManifest(manifest(({ samples }) => copy(samples, 51, 50))).length, 100, 'twins inside one part spoil nothing');
});

test('the examples come from the site', async (t) => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (address) => {
    asked.push(address);
    return new Response(text);
  });
  assert.equal((await loadDataset()).length, 100);
  assert.deepEqual(asked, ['/samples/manifest.json']);
});

test('a set that did not come and a set that is damaged are different errors', async (t) => {
  const offline = new TypeError('fetch failed');
  const cases = [
    ['no network', () => { throw offline; }, 'examplesUnavailable', (cause) => cause === offline],
    ['no file', () => new Response(text, { status: 404 }), 'examplesUnavailable', (cause) => cause.message === 'HTTP 404'],
    ['not JSON', () => new Response('<!doctype html>'), 'examplesUnavailable', (cause) => cause instanceof SyntaxError],
    ['not a set', () => new Response('{}'), 'examplesDamaged', (cause) => cause === undefined],
  ];
  const mock = t.mock.method(globalThis, 'fetch', async () => {});
  for (const [name, answer, code, isCause] of cases) {
    mock.mock.mockImplementation(async () => answer());
    await assert.rejects(loadDataset(), (error) => error instanceof LabError && error.code === code && isCause(error.cause), name);
  }
});
