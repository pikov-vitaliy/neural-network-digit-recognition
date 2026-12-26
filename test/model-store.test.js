import './support/shared-imports.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DigitNetwork } from '../src/shared/neural-network.js';
import { CnnNetwork } from '../src/shared/cnn-network.js';

const { parseModel, parseCnnModel, validateModel, cleanHistory } = await import('../public/js/model-store.js');

const refuses = (code) => (error) => {
  assert.equal(error.name, 'LabError', error.stack);
  assert.equal(error.code, code);
  return true;
};
const text = (network, change = () => {}) => { const value = network.toJSON(); change(value); return JSON.stringify(value); };
const base64 = (numbers) => Buffer.from(Float32Array.from(numbers).buffer).toString('base64');

test('model validation rejects unsafe unseen inputs before replacing the active model', () => {
  const network = new DigitNetwork();
  network.layers[0].weights[0] = 2e6;
  const samples = [{ pixels: new Float32Array(256), label: 0 }];
  assert.ok(Number.isFinite(network.evaluate(samples).loss));
  const restored = parseModel(JSON.stringify(network.toJSON()));
  assert.throws(() => validateModel(restored, samples, samples), refuses('modelRange'));
});

test('the safe range covers every weight together, of either sign and in every layer', () => {
  for (const sign of [1, -1]) {
    for (const [layer, inputs] of [[0, 256], [1, 16], [2, 12]]) {
      const network = new DigitNetwork();
      const neuron = network.layers[layer].weights.subarray(inputs, 2 * inputs);
      neuron.fill(sign * 1e6 / inputs * 0.99);
      validateModel(network, [], []);
      neuron.fill(sign * 1e6 / inputs * 1.01);
      assert.throws(() => validateModel(network, [], []), refuses('modelRange'), `layer ${layer}, sign ${sign}`);
    }
  }
});

test('the safe range covers every neuron and its bias', () => {
  for (const [layer, last] of [[0, 15], [1, 11], [2, 9]]) {
    for (const sign of [1, -1]) {
      const network = new DigitNetwork();
      network.layers[layer].biases[last] = sign * 9.9e5;
      validateModel(network, [], []);
      network.layers[layer].biases[last] = sign * 1.01e6;
      assert.throws(() => validateModel(network, [], []), refuses('modelRange'), `layer ${layer}, sign ${sign}`);
    }
  }
});

test('valid model import preserves predictions and recomputes finite metrics', () => {
  const network = new DigitNetwork();
  const pixels = new Float32Array(256).fill(0.25);
  network.trainExample(pixels, 3);
  const restored = parseModel(JSON.stringify(network.toJSON()));
  assert.equal(restored.steps, 1);
  assert.deepEqual(restored.forward(pixels).probabilities, network.forward(pixels).probabilities);
  assert.deepEqual(validateModel(restored, [{ pixels, label: 3 }], [{ pixels, label: 2 }]), {
    training: network.evaluate([{ pixels, label: 3 }]), validation: network.evaluate([{ pixels, label: 2 }]),
  });
});

test('valid convolutional model import preserves predictions and recomputes finite metrics', () => {
  const network = new CnnNetwork();
  const pixels = new Float32Array(256).fill(0.25);
  network.trainExample(pixels, 3);
  const restored = parseCnnModel(JSON.stringify(network.toJSON()));
  assert.equal(restored.steps, 1);
  assert.deepEqual(restored.forward(pixels).probabilities, network.forward(pixels).probabilities);
  assert.deepEqual(validateModel(restored, [{ pixels, label: 3 }], [{ pixels, label: 2 }]), {
    training: network.evaluate([{ pixels, label: 3 }]), validation: network.evaluate([{ pixels, label: 2 }]),
  });
});

test('metrics that cannot be computed refuse the model', () => {
  assert.throws(() => validateModel(new CnnNetwork(), [{ pixels: new Float32Array(255), label: 0 }], []), refuses('modelRange'));
  assert.throws(() => validateModel({ evaluate: () => ({ loss: NaN, accuracy: 1 }) }, [], []), refuses('modelRange'));
});

test('a file of the first network is refused with the reason', () => {
  const network = new DigitNetwork();
  const cases = [
    ['modelNotJson', '{"version":'],
    ['modelIsConvolutional', text(new CnnNetwork())],
    ['modelVersion', text(network, (value) => { value.version = 2; })],
    ['modelVersion', 'null'],
    ['modelShape', text(new DigitNetwork({ sizes: [256, 16, 10] }))],
    ['modelShape', text(new DigitNetwork({ sizes: [256, 12, 16, 10] }))],
    ['modelShape', text(network, (value) => { value.layers.pop(); })],
    ['modelShape', text(network, (value) => { value.layers[0].biases = base64([0]); })],
    ['modelData', text(network, (value) => { value.layers[0].weights = '***'; })],
    ['modelSteps', text(network, (value) => { value.steps = -1; })],
    ['modelSteps', text(network, (value) => { delete value.steps; })],
    ['modelNumbers', text(network, (value) => { value.layers[2].biases = base64([NaN, ...Array(9).fill(0)]); })],
  ];
  for (const [code, file] of cases) assert.throws(() => parseModel(file), refuses(code), file.slice(0, 60));
  assert.equal(parseModel(text(network, (value) => { value.steps = 960; })).steps, 960);
});

test('a file of the convolutional network is refused with the reason', () => {
  const network = new CnnNetwork();
  const cases = [
    ['modelNotJson', ''],
    ['modelIsConnected', text(new DigitNetwork())],
    ['modelVersion', text(network, (value) => { value.version = 2; })],
    ['modelVersion', text(network, (value) => { delete value.kind; })],
    ['modelVersion', 'null'],
    ['modelShape', text(network, (value) => { value.parameters.dense.weights.push(0); })],
    ['modelShape', text(network, (value) => { value.parameters.conv1.biases[0] = null; })],
    ['modelSteps', text(network, (value) => { value.steps = 0.5; })],
    ['modelRange', text(network, (value) => { value.parameters.conv1.weights[0] = 2e6; })],
  ];
  for (const [code, file] of cases) assert.throws(() => parseCnnModel(file), refuses(code), file.slice(0, 60));
  assert.equal(parseCnnModel(text(network, (value) => { value.steps = 960; })).steps, 960);
});

const row = { epoch: 1, steps: 80, loss: 1, trainAccuracy: 0.5, validationAccuracy: 0.4 };

test('saved history ignores invalid metrics and steps outside the saved model', () => {
  const history = [row, null, 7, { ...row, epoch: 2, steps: 161 },
    { ...row, epoch: 2, steps: 80.5 }, { ...row, epoch: 2, steps: -1 }, { ...row, epoch: 2, loss: -1 }, { ...row, epoch: 2, loss: null },
    { ...row, epoch: 2, trainAccuracy: 2 }, { ...row, epoch: 2, validationAccuracy: -1 }, { epoch: 2, steps: 80, loss: 1 }];
  assert.deepEqual(cleanHistory(history, 160), [row]);
  assert.deepEqual(cleanHistory(history, 80), [row]);
  assert.deepEqual(cleanHistory(history, 79), []);
  assert.deepEqual(cleanHistory([row, { ...row, epoch: 2, steps: 160 }], 160), [row, { ...row, epoch: 2, steps: 160 }]);
});

test('an epoch with no right answer at all stays in the history', () => {
  const nothing = { ...row, trainAccuracy: 0, validationAccuracy: 0 };
  assert.deepEqual(cleanHistory([nothing], 80), [nothing]);
});

test('saved history keeps the rows where epochs and steps rise together', () => {
  const kept = (...pairs) => cleanHistory(pairs.map(([epoch, steps]) => ({ ...row, epoch, steps })), 240).map(({ epoch, steps }) => [epoch, steps]);
  assert.deepEqual(kept([0, 10], [1, 80], [1, 90], [3, 100], [2, 110], [4, 120], [4.5, 130], ['5', 140]), [[1, 80], [3, 100], [4, 120]]);
  assert.deepEqual(kept([-1, 10], [41, 41], [42, 42]), [[41, 41], [42, 42]], 'an epoch has at least one step');
  assert.deepEqual(kept([81, 80], [80, 80], [82, 81], [82, 82]), [[80, 80], [82, 82]]);
  assert.deepEqual(kept([1, 160], [2, 80], [2, 160], [240, 240]), [[1, 160]], 'steps never go back, and eighty of them are not 239 epochs');
});

test('saved history accepts the names of the second network in 1.x and drops unknown fields', () => {
  assert.deepEqual(cleanHistory([{ epoch: 1, steps: 80, loss: 0, train: 0, validation: 1, extra: 'x' }], 80),
    [{ epoch: 1, steps: 80, loss: 0, trainAccuracy: 0, validationAccuracy: 1 }]);
  assert.deepEqual(cleanHistory([{ epoch: 1, steps: 80, loss: 0, train: 1.5, validation: 1 }], 80), []);
});

test('saved history keeps the last 100 epochs', () => {
  const rows = Array.from({ length: 103 }, (_, index) => ({ ...row, epoch: index + 1, steps: 80 * (index + 1) }));
  const kept = cleanHistory(rows, 80 * 103);
  assert.equal(kept.length, 100);
  assert.equal(kept[0].epoch, 4);
  assert.equal(kept.at(-1).epoch, 103);
});

test('a history that is not a list, or has no valid step count, is empty', () => {
  for (const rows of [undefined, null, 'rows', { 0: row, length: 1 }]) assert.deepEqual(cleanHistory(rows, 80), []);
  for (const steps of [undefined, NaN, -1, 80.5, '80']) assert.deepEqual(cleanHistory([row], steps), []);
  assert.deepEqual(cleanHistory([row], 80), [row]);
});
