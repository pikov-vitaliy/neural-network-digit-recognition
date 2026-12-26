import './support/shared-imports.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CnnNetwork } from '../src/shared/cnn-network.js';
import { prepareGalleryPixels } from '../src/shared/image.js';

const { STAGES, cellOf, explainScore, fitSelection, flatCell, flatIndex, mapOf, mostActive, tensorOf, windowOf } = await import('../public/js/cnn-math.js');

const { samples } = JSON.parse(readFileSync(new URL('../public/samples/manifest.json', import.meta.url), 'utf8'));
const inputs = samples.map(({ pixels }) => prepareGalleryPixels(Buffer.from(pixels, 'base64')));
const network = new CnnNetwork();
for (let index = 0; index < 100; index += 5) network.trainExample(inputs[index], samples[index].label);
const { trace, probabilities } = network.forward(inputs[42]);

const SHAPES = { input: [16, 16, 1], conv1: [16, 16, 8], pool1: [8, 8, 8], conv2: [8, 8, 16], pool2: [4, 4, 16], flat: [4, 4, 16] };
const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? 'value'}: ${actual}, expected ${expected}`);

function* cellsOf(stage) {
  const [height, width, maps] = SHAPES[stage];
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) for (let map = 0; map < maps; map += 1) yield { stage, map, y, x };
}
/** The number of a stage, or zero outside its map: the padding of the convolution. */
function read(stage, y, x, map) {
  const [height, width] = SHAPES[stage];
  return y < 0 || x < 0 || y >= height || x >= width ? 0 : cellOf(tensorOf(trace, stage), y, x, map);
}

test('every stage shows its own numbers', () => {
  assert.deepEqual(STAGES, ['input', 'conv1', 'pool1', 'conv2', 'pool2', 'flat', 'output']);
  for (const [stage, shape] of Object.entries(SHAPES)) {
    const tensor = tensorOf(trace, stage);
    assert.deepEqual(tensor.shape, shape, stage);
    assert.equal(tensor.data.length, shape[0] * shape[1] * shape[2], stage);
  }
  assert.deepEqual(Array.from(tensorOf(trace, 'input').data), Array.from(inputs[42]));
  assert.equal(tensorOf(trace, 'output'), null);
});

test('a cell and a map are read by row, column and map', () => {
  // Two rows, three columns, two maps; the number says where it is: map, row, column.
  const tensor = { shape: [2, 3, 2], data: [0, 100, 1, 101, 2, 102, 10, 110, 11, 111, 12, 112] };
  assert.equal(cellOf(tensor, 1, 2, 0), 12);
  assert.equal(cellOf(tensor, 0, 1, 1), 101);
  assert.deepEqual(mapOf(tensor, 0), [0, 1, 2, 10, 11, 12]);
  assert.deepEqual(mapOf(tensor, 1), [100, 101, 102, 110, 111, 112]);
});

test('the most active cell is the largest number of the stage or of one map', () => {
  const tensor = { shape: [2, 3, 2], data: [0, 1, 5, 2, 0, 9, 5, 0, 3, 9, 0, 0] };
  assert.deepEqual(mostActive(tensor), { map: 1, y: 0, x: 2, value: 9 }, 'the first of two equal ones');
  assert.deepEqual(mostActive(tensor, 0), { map: 0, y: 0, x: 1, value: 5 });
  assert.deepEqual(mostActive({ shape: [2, 1, 2], data: [4, 0, 8, 0] }, 1), { map: 1, y: 0, x: 0, value: 0 }, 'a silent map gives its corner');
  assert.deepEqual(mostActive({ shape: [2, 1, 2], data: [4, 0, 8, 0] }), { map: 0, y: 1, x: 0, value: 8 });
  assert.deepEqual(mostActive({ shape: [1, 1, 1], data: [0] }), { map: 0, y: 0, x: 0, value: 0 });
});

test('the window of a convolution times its filter plus the bias gives every number of the map', () => {
  let checked = 0;
  for (const [stage, channels] of [['conv1', 1], ['conv2', 8]]) {
    const { weights, biases } = network[stage];
    for (const cell of cellsOf(stage)) {
      const window = windowOf(cell);
      assert.equal(window.size, 3);
      assert.equal(window.maps.length, channels);
      let sum = biases[cell.map];
      for (const channel of window.maps) {
        for (let row = 0; row < 3; row += 1) {
          for (let column = 0; column < 3; column += 1) {
            sum += read(window.from, window.y + row, window.x + column, channel) * weights[cell.map * channels * 9 + channel * 9 + row * 3 + column];
          }
        }
      }
      const name = `${stage}, map ${cell.map}, row ${cell.y}, column ${cell.x}`;
      close(trace[stage].z.data[(cell.y * SHAPES[stage][1] + cell.x) * SHAPES[stage][2] + cell.map], sum, name);
      close(read(stage, cell.y, cell.x, cell.map), Math.max(0, sum), name);

      const shown = network.inspectConv(stage === 'conv1' ? 1 : 2, cell.map, cell.y, cell.x, trace);
      assert.equal(shown.terms.length, channels * 9);
      close(shown.terms.reduce((total, { product }) => total + product, 0) + shown.bias, sum, `${name}, products of the inspector`);
      close(shown.channelSums.reduce((total, value) => total + value, 0) + shown.bias, shown.z, `${name}, sums of the maps`);
      checked += 1;
    }
  }
  assert.equal(checked, 16 * 16 * 8 + 8 * 8 * 16);
});

test('the window of a maximum holds the number that goes on, and the marked cell is that number', () => {
  let distinct = 0;
  for (const [stage, layer] of [['pool1', 1], ['pool2', 2]]) {
    for (const cell of cellsOf(stage)) {
      const window = windowOf(cell);
      assert.deepEqual({ from: window.from, maps: window.maps, size: window.size }, { from: `conv${layer}`, maps: [cell.map], size: 2 });
      const four = [];
      for (let row = 0; row < 2; row += 1) for (let column = 0; column < 2; column += 1) four.push(read(window.from, window.y + row, window.x + column, cell.map));
      let largest = four[0];
      for (const value of four) if (value > largest) largest = value;
      const name = `${stage}, map ${cell.map}, row ${cell.y}, column ${cell.x}`;
      assert.equal(read(stage, cell.y, cell.x, cell.map), largest, name);

      const shown = network.inspectPool(layer, cell.map, cell.y, cell.x, trace);
      assert.equal(shown.max, largest, name);
      assert.deepEqual(shown.cells.map(({ value }) => value), four, name);
      assert.deepEqual(shown.cells.flatMap(({ selected }, place) => (selected ? [place] : [])), [four.indexOf(largest)], name);
      if (new Set(four).size === 4) distinct += 1;
    }
  }
  assert.ok(distinct > 100, `the maximum was unique in ${distinct} windows only`);
});

test('the row of 256 numbers and the maps point at each other', () => {
  const seen = new Set();
  for (const cell of cellsOf('flat')) {
    const index = flatIndex(cell);
    seen.add(index);
    assert.deepEqual(flatCell(index), { y: cell.y, x: cell.x, map: cell.map });
    assert.equal(trace.flat[index], read('pool2', cell.y, cell.x, cell.map));
    assert.deepEqual(windowOf(cell), { from: 'pool2', maps: [cell.map], y: cell.y, x: cell.x, size: 1 });
  }
  assert.equal(seen.size, 256);
  assert.equal(flatIndex({ y: 1, x: 2, map: 3 }), 99);
  assert.equal(windowOf({ stage: 'input', map: 0, y: 0, x: 0 }), null);
  assert.equal(windowOf({ stage: 'output', digit: 3 }), null);
});

test('the score of a digit is its bias and 256 addends', () => {
  for (let digit = 0; digit < 10; digit += 1) {
    const { links, bias, z, share } = explainScore(trace, digit);
    assert.equal(links.length, 256);
    assert.equal(bias, network.dense.biases[digit]);
    assert.notEqual(bias, 0);
    let sum = network.dense.biases[digit];
    for (let source = 0; source < 256; source += 1) {
      const weight = network.dense.weights[digit * 256 + source];
      assert.deepEqual(links[source], { source, signal: trace.flat[source], weight, addend: weight * trace.flat[source] });
      sum += weight * trace.flat[source];
    }
    assert.equal(z, sum, `digit ${digit}`);
    assert.equal(share, probabilities[digit]);
  }
});

test('a selection never leaves its stage', () => {
  const base = { map: 99, y: 99, x: 99, channel: 99, digit: 3, source: 5 };
  for (const [stage, [height, width, maps]] of Object.entries(SHAPES)) {
    assert.deepEqual(fitSelection({ ...base, stage }, trace), { stage, map: maps - 1, y: height - 1, x: width - 1, channel: 7, digit: 3, source: 5 });
  }
  const odd = fitSelection({ stage: 'conv1', map: -4, y: 2.9, x: NaN, channel: undefined, digit: 1, source: 0 }, trace);
  assert.deepEqual(odd, { stage: 'conv1', map: 0, y: 2, x: 0, channel: 0, digit: 1, source: 0 });
  const kept = { stage: 'conv2', map: 15, y: 7, x: 3, channel: 7, digit: 1, source: 0 };
  assert.deepEqual(fitSelection(kept, trace), kept);

  const answer = (digit, source) => {
    const fitted = fitSelection({ ...base, stage: 'output', digit, source }, trace);
    return [fitted.digit, fitted.source, fitted.map];
  };
  assert.deepEqual(answer(9, 255), [9, 255, 99]);
  assert.deepEqual(answer(0, 256), [0, 255, 99]);
  assert.deepEqual(answer(10, -1), [0, 0, 99]);
  assert.deepEqual(answer(NaN, 4.7), [0, 4, 99]);
});
