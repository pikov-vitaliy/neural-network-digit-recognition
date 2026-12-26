import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DigitNetwork } from '../src/shared/neural-network.js';
import { prepareGalleryPixels } from '../src/shared/image.js';
import { explainNeuron, strongest, tracePath, writeSum } from '../public/js/network-math.js';

const SIZES = [256, 16, 12, 10];
const { samples } = JSON.parse(readFileSync(new URL('../public/samples/manifest.json', import.meta.url), 'utf8'));
const inputs = samples.map(({ pixels }) => prepareGalleryPixels(Buffer.from(pixels, 'base64')));

/** Trained a little, so that the biases are no longer zero. */
const network = new DigitNetwork();
for (let index = 0; index < 100; index += 3) network.trainExample(inputs[index], samples[index].label);
const result = network.forward(inputs[42]);

/** The addends of a neuron written straight from the definition: weight × signal of the layer before. */
function addendsOf(layer, index) {
  const signals = result.activations[layer - 1];
  const list = [];
  for (let source = 0; source < SIZES[layer - 1]; source += 1) {
    list.push(network.layers[layer - 1].weights[index * SIZES[layer - 1] + source] * signals[source]);
  }
  return list;
}
const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? 'value'}: ${actual}, expected ${expected}`);
const links = (...addends) => addends.map((addend, source) => ({ source, addend }));
const sourcesOf = (list) => list.map(({ source }) => source);

test('every neuron is written as the very sum the network has calculated, bias included', () => {
  let checked = 0;
  for (const layer of [1, 2, 3]) {
    for (let index = 0; index < SIZES[layer]; index += 1) {
      const neuron = explainNeuron(network, result, { layer, index });
      const expected = addendsOf(layer, index);
      const name = `layer ${layer}, neuron ${index}`;
      assert.equal(neuron.layer, layer);
      assert.equal(neuron.index, index);
      assert.deepEqual(neuron.links.map(({ addend }) => addend), expected, name);
      assert.deepEqual(sourcesOf(neuron.links), expected.map((_, source) => source), name);
      for (const { source, signal, weight } of neuron.links) {
        assert.equal(signal, result.activations[layer - 1][source]);
        assert.equal(weight, network.layers[layer - 1].weights[index * SIZES[layer - 1] + source]);
      }
      const { bias } = neuron;
      assert.equal(bias, network.layers[layer - 1].biases[index], name);
      assert.notEqual(bias, 0, `${name}: the test needs a bias that matters`);
      // The same order of additions as in forward, so even the rounding is the same.
      let sum = bias;
      for (const { addend } of neuron.links) sum += addend;
      assert.equal(sum, result.sums[layer - 1][index], name);
      assert.equal(neuron.z, sum, name);
      if (layer < 3) close(neuron.activation, Math.fround(1 / (1 + Math.exp(-sum))), name);
      else assert.equal(neuron.activation, result.probabilities[index], name);
      checked += 1;
    }
  }
  assert.equal(checked, 38);
});

test('the strongest addends are chosen by size, whatever the sign; zeros are left out', () => {
  const list = links(0.5, -3, 0, 2, -0.5, 3, -0);
  assert.deepEqual(sourcesOf(strongest(list, 3)), [1, 5, 3], 'equal sizes keep the order of the sources');
  assert.deepEqual(sourcesOf(strongest(list, 100)), [1, 5, 3, 0, 4]);
  assert.deepEqual(strongest(links(0, 0), 5), []);
  assert.deepEqual(strongest(list, 0), []);
  assert.deepEqual(sourcesOf(list), [0, 1, 2, 3, 4, 5, 6], 'the given list keeps its order');
});

test('the short sum keeps everything that is not shown in "more inputs"', () => {
  const list = links(1, -8, 0, 4, 16, -2, 32, 0.5);
  const { main, others, othersCount } = writeSum(list);
  assert.deepEqual(main.map(({ addend }) => addend), [32, 16, -8, 4, -2]);
  assert.equal(others, 1.5);
  assert.equal(othersCount, 3, 'a link that adds nothing is still an input');
  assert.deepEqual(writeSum(list, { count: 2 }).others, 1 - 8 + 4 - 2 + 0.5);
  assert.deepEqual(writeSum(links(0, 7, 0)), { main: [{ source: 1, addend: 7 }], others: 0, othersCount: 2 });
});

test('a chosen input stays in sight and takes the last place, without being counted twice', () => {
  const list = links(1, -8, 0, 4, 16, -2, 32, 0.5);
  const small = writeSum(list, { keep: 7 });
  assert.deepEqual(sourcesOf(small.main), [6, 4, 1, 3, 7]);
  assert.equal(small.others, -1);
  assert.equal(small.othersCount, 3);
  const silent = writeSum(list, { keep: 2 });
  assert.deepEqual(sourcesOf(silent.main), [6, 4, 1, 3, 2], 'also when it adds nothing');
  assert.equal(silent.others, -0.5);
  assert.deepEqual(writeSum(list, { keep: 6 }), writeSum(list), 'already among the largest');
  assert.deepEqual(writeSum(list, { keep: 99 }), writeSum(list), 'no such input');
  assert.deepEqual(sourcesOf(writeSum(links(5, 0, 0), { keep: 2 }).main), [0, 2], 'nothing is pushed out while there is room');
});

test('the short sum of real neurons plus the bias is the sum of the network', () => {
  for (const [layer, count] of [[1, 16], [2, 12], [3, 10]]) {
    for (let index = 0; index < count; index += 1) {
      const { links: all, bias } = explainNeuron(network, result, { layer, index });
      for (const keep of [null, 0, 9]) {
        const { main, others, othersCount } = writeSum(all, { keep });
        const expected = addendsOf(layer, index);
        assert.equal(main.length, 5);
        assert.equal(othersCount, SIZES[layer - 1] - 5);
        const rest = expected.filter((_, source) => !sourcesOf(main).includes(source));
        close(others, rest.reduce((sum, addend) => sum + addend, 0));
        close(main.reduce((sum, { addend }) => sum + addend, others) + bias, result.sums[layer - 1][index], `layer ${layer}, neuron ${index}`);
      }
    }
  }
});

/** The `count` sources with the largest addends, found one after another. */
function largestSources(addends, count) {
  const chosen = [];
  while (chosen.length < count) {
    let best = -1;
    for (let source = 0; source < addends.length; source += 1) {
      if (!chosen.includes(source) && addends[source] !== 0 && (best < 0 || Math.abs(addends[source]) > Math.abs(addends[best]))) best = source;
    }
    if (best < 0) break;
    chosen.push(best);
  }
  return chosen;
}

test('the path of an answer starts at the chosen neuron and follows the largest addends to the pixels', () => {
  const plans = {
    3: [[3, 12, 3], [2, 5, 4], [1, 14, 0]],
    2: [[2, 16, 4], [1, 14, 0]],
    1: [[1, 28, 0]],
  };
  let checked = 0;
  for (const [chosenLayer, index] of [[3, 0], [3, 7], [2, 0], [2, 11], [1, 0], [1, 15]]) {
    const edges = tracePath(network, result, { layer: chosenLayer, index });
    let targets = [index];
    let expectedCount = 0;
    for (const [layer, count, goOn] of plans[chosenLayer]) {
      const here = edges.filter((edge) => edge.layer === layer);
      const total = new Map();
      for (const target of targets) {
        const addends = addendsOf(layer, target);
        const sources = largestSources(addends, count);
        const own = here.filter((edge) => edge.target === target);
        assert.deepEqual(own.map(({ source }) => source), sources, `layer ${layer}, neuron ${target}`);
        for (const { source, addend, share } of own) {
          assert.equal(addend, addends[source]);
          close(share, Math.abs(addend) / Math.abs(addends[sources[0]]));
          total.set(source, (total.get(source) ?? 0) + Math.abs(addend));
        }
        expectedCount += sources.length;
      }
      assert.deepEqual([...new Set(here.map(({ target }) => target))], targets, `the neurons of layer ${layer} on the path`);
      const names = [...total.keys()];
      targets = largestSources(names.map((name) => total.get(name)), goOn).map((place) => names[place]);
    }
    assert.equal(edges.length, expectedCount, 'no other edges');
    checked += expectedCount;
  }
  assert.ok(checked > 300, `only ${checked} edges were checked`);
});

test('a neuron without incoming signals has no path', () => {
  const silent = network.forward(new Float32Array(256));
  assert.deepEqual(tracePath(network, silent, { layer: 1, index: 3 }), []);
  assert.ok(tracePath(network, silent, { layer: 3, index: 3 }).every(({ layer }) => layer > 1), 'an empty sheet has no pixels to come to');
});
