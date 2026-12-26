import './support/shared-imports.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DigitNetwork } from '../src/shared/neural-network.js';
import { CnnNetwork } from '../src/shared/cnn-network.js';
import { prepareGalleryPixels } from '../src/shared/image.js';

const { ModelSession } = await import('../public/js/model-session.js');
const { readManifest } = await import('../public/js/dataset.js');

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
// Made by the code of 1.1.0: 12 epochs of both networks, the answers for all 100 examples and one single step.
const reference = readJson('./support/reference-1.1.0.json');
const samples = readJson('../public/samples/manifest.json').samples
  .map((sample) => ({ ...sample, input: prepareGalleryPixels(Uint8Array.from(Buffer.from(sample.pixels, 'base64'))) }));

// Math.exp and Math.cos may differ in the last digits between versions of V8.
const TOLERANCE = 1e-6;
const MLP_KEY = 'ai-engineers-digit-lab-model-v1';
const CNN_KEY = 'ai-engineers-digit-lab-cnn-v1';
const OLD_HISTORY_KEY = 'ai-engineers-digit-lab-history-v1';

const NETWORKS = {
  mlp: {
    key: MLP_KEY, stepRate: 0.35, cycleRate: 0.3, fromJSON: (value) => DigitNetwork.fromJSON(value), create: () => new DigitNetwork(),
    blocks: (network) => network.layers, stored: (value) => value,
    decode: (value) => value.layers.flatMap(({ weights, biases }) => [Buffer.from(weights, 'base64'), Buffer.from(biases, 'base64')]),
  },
  cnn: {
    key: CNN_KEY, stepRate: 0.03, cycleRate: 0.03, fromJSON: (value) => CnnNetwork.fromJSON(value), create: () => new CnnNetwork(),
    blocks: (network) => [network.conv1, network.conv2, network.dense], stored: (value) => value.model,
    decode: (value) => ['conv1', 'conv2', 'dense'].flatMap((name) => [value.parameters[name].weights, value.parameters[name].biases])
      .map((numbers) => Buffer.from(Float64Array.from(numbers).buffer)),
  },
};
const KINDS = Object.keys(NETWORKS);

const parameterBytes = (kind, network) => Buffer.concat(NETWORKS[kind].blocks(network)
  .flatMap(({ weights, biases }) => [weights, biases])
  .map((array) => Buffer.from(array.buffer, array.byteOffset, array.byteLength)));
const exportedBytes = (kind, session) => Buffer.concat(NETWORKS[kind].decode(JSON.parse(session.exportFile().text)));
const assertSameBytes = (actual, expected, message) => assert.ok(actual.equals(expected), message);
const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) <= TOLERANCE, `${message}: ${actual} instead of ${expected}`);
const refuses = (code) => (error) => {
  assert.equal(error.name, 'LabError', error.stack);
  assert.equal(error.code, code);
  return true;
};
const pixelKey = (pixels) => Buffer.from(Float32Array.from(pixels).buffer).toString('base64');
const instantly = async () => {};
const quick = { pause: instantly, breathe: instantly };

class MemoryStorage {
  map = new Map();
  getItem(key) { return this.map.get(key) ?? null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
}

function openSession(kind, storage = new MemoryStorage()) {
  const session = new ModelSession(kind, { storage });
  session.setSamples(samples);
  return session;
}

const savedValue = (kind, storage) => JSON.parse(storage.getItem(NETWORKS[kind].key));

/** Everything a refused operation must leave alone. */
const snapshot = (kind, session) => ({
  bytes: parameterBytes(kind, session.network).toString('base64'), steps: session.network.steps, history: structuredClone(session.history),
  saved: session.saved, prediction: session.prediction, stored: session.storage?.getItem(NETWORKS[kind].key),
});

function assertStoredCopy(kind, session, message) {
  const stored = savedValue(kind, session.storage);
  assert.equal(NETWORKS[kind].stored(stored).steps, session.network.steps, message);
  assertSameBytes(Buffer.concat(NETWORKS[kind].decode(NETWORKS[kind].stored(stored))), parameterBytes(kind, session.network), message);
  assert.deepEqual(stored.history, session.history, message);
  assert.equal(session.saved, true, message);
}

/** Steps that cost nothing: for the tests about the cycle and the history, not about the weights. */
function makeCheap({ network }, onStep = () => {}) {
  network.prepareTrainingStep = (pixels, label, rate) => ({ pixels, label, rate, weightsAfter: [], biasesAfter: [] });
  network.applyTrainingStep = (plan) => { onStep(plan); network.steps += 1; };
  network.evaluate = () => ({ loss: 0.5, accuracy: 0.5 });
}

function makeReal({ network }) {
  for (const name of ['prepareTrainingStep', 'applyTrainingStep', 'evaluate']) delete network[name];
}

/** Tells about every step of the network before it is calculated. */
function watchSteps({ network }, onStep) {
  const { prepareTrainingStep } = network;
  network.prepareTrainingStep = (pixels, label, rate, selection) => {
    onStep({ pixels, label, rate });
    return prepareTrainingStep.call(network, pixels, label, rate, selection);
  };
}

/** One step towards five, as a press of the button makes it. */
function teachFive(session) {
  session.recognize(five.input, 1);
  return session.applyStep(session.planStep(5, { inputVersion: 1 }), { inputVersion: 1 });
}

/** The pixels of a digit from the gallery. */
const gallery = (id) => samples.find((sample) => sample.id === id);
const five = gallery('digit-5-00');
const heldOut = samples.find((sample) => sample.split === 'validation');

const cycles = new Map();
/** The full cycle is run once for each network and only read afterwards. */
function fullCycle(kind) {
  if (!cycles.has(kind)) {
    cycles.set(kind, (async () => {
      const session = openSession(kind);
      const calls = [];
      const epochs = [];
      watchSteps(session, ({ pixels, label, rate }) => calls.push({ key: pixelKey(pixels), label, rate }));
      const outcome = await session.train({ ...quick, onEpoch: (epoch) => epochs.push(epoch) });
      delete session.network.prepareTrainingStep;
      return { session, calls, epochs, outcome };
    })());
  }
  return cycles.get(kind);
}

test('the built-in set has 80 training and 20 held-out examples, all different', () => {
  assert.equal(samples.filter((sample) => sample.split === 'train').length, 80);
  assert.equal(samples.filter((sample) => sample.split === 'validation').length, 20);
  assert.equal(new Set(samples.map((sample) => pixelKey(sample.input))).size, 100);
  assert.equal(reference.version, '1.1.0');
});

test('the page reads the same examples from the list, and a damaged list is refused as a whole', () => {
  const manifest = readJson('../public/samples/manifest.json');
  const read = readManifest(manifest);
  assert.deepEqual(read.map(({ id, label, split }) => ({ id, label, split })), samples.map(({ id, label, split }) => ({ id, label, split })));
  read.forEach((sample, index) => assert.equal(pixelKey(sample.input), pixelKey(samples[index].input), sample.id));

  const damages = {
    'one example is missing': (value) => { value.samples.pop(); },
    'one example too many': (value) => { value.samples.push(value.samples[0]); },
    'another size': (value) => { value.imageSize = 28; },
    'no such digit': (value) => { value.samples[4].label = 10; },
    'no such split': (value) => { value.samples[4].split = 'test'; },
    'a picture is cut off': (value) => { value.samples[4].pixels = value.samples[4].pixels.slice(0, 40); },
  };
  for (const [name, damage] of Object.entries(damages)) {
    const value = structuredClone(manifest);
    damage(value);
    assert.throws(() => readManifest(value), refuses('examplesDamaged'), name);
  }
});

test('an example that belongs to neither part does not train the network', () => {
  const session = new ModelSession('mlp');
  session.setSamples([...samples, { ...five, id: 'stranger', split: 'test' }]);
  assert.equal(session.training.length, 80);
  assert.equal(session.validation.length, 20);
});

for (const kind of KINDS) {
  const { key, stepRate, cycleRate, fromJSON, create } = NETWORKS[kind];
  const expected = reference[kind];

  test(`${kind}: 12 epochs give the numbers of 1.1.0`, async () => {
    const { session, epochs, outcome } = await fullCycle(kind);
    assert.equal(outcome, 'done');
    assert.equal(session.busy, false);
    assert.equal(expected.epochs.length, 12);
    assert.equal(session.history.length, 12);
    expected.epochs.forEach((row, index) => {
      const actual = session.history[index];
      assert.equal(actual.epoch, index + 1);
      assert.equal(actual.steps, row.steps);
      close(actual.loss, row.loss, `loss of epoch ${row.epoch}`);
      assert.equal(actual.trainAccuracy, row.trainAccuracy);
      assert.equal(actual.validationAccuracy, row.validationAccuracy);
      assert.equal(epochs[index].cycle, index + 1);
      assert.equal(epochs[index].epochs, 12);
      assert.equal(epochs[index].metrics.training.loss, actual.loss);
      assert.equal(epochs[index].metrics.validation.accuracy, row.validationAccuracy);
    });
    assert.equal(session.network.steps, 960);
    assertStoredCopy(kind, session, 'the finished cycle is saved');
  });

  test(`${kind}: after the cycle all 100 answers are those of 1.1.0`, async () => {
    const { session } = await fullCycle(kind);
    assert.equal(Object.keys(expected.answers).length, 100);
    for (const { id, input } of samples) {
      const [digit, probability] = expected.answers[id];
      const answer = session.peek(input);
      assert.equal(answer.prediction, digit, id);
      close(answer.confidence, probability, id);
    }
  });

  test(`${kind}: every epoch takes each of the 80 training examples once and no held-out one`, async () => {
    const { calls } = await fullCycle(kind);
    const labels = new Map(samples.filter((sample) => sample.split === 'train').map((sample) => [pixelKey(sample.input), sample.label]));
    assert.equal(calls.length, 960);
    const orders = new Set();
    for (let epoch = 0; epoch < 12; epoch += 1) {
      const part = calls.slice(epoch * 80, epoch * 80 + 80);
      assert.equal(new Set(part.map((call) => call.key)).size, 80, `epoch ${epoch + 1}`);
      for (const call of part) {
        assert.equal(labels.get(call.key), call.label, `epoch ${epoch + 1}`);
        assert.equal(call.rate, cycleRate);
      }
      orders.add(part.map((call) => call.key).join());
    }
    assert.equal(orders.size, 12, 'the order changes from epoch to epoch');
  });

  test(`${kind}: every cycle takes the examples in the order and at the rate of the first one`, async () => {
    // 1.1.0 started its random numbers anew for each cycle.
    const session = openSession(kind);
    const calls = [];
    makeCheap(session, ({ pixels, label, rate }) => calls.push(`${label} ${rate} ${pixelKey(pixels)}`));
    await session.train({ ...quick, epochs: 2 });
    await session.train({ ...quick, epochs: 2 });
    assert.equal(calls.length, 320);
    assert.ok(calls.slice(160).join() === calls.slice(0, 160).join(), 'the second cycle differs');
  });

  test(`${kind}: the page gets time to work between the steps and between the epochs`, async () => {
    for (const given of [{ pause: instantly }, { breathe: instantly }]) {
      const session = openSession(kind);
      makeCheap(session);
      setTimeout(() => session.stop(), 0);
      assert.equal(await session.train(given), 'stopped', `only ${Object.keys(given)} is replaced`);
      assert.ok(session.network.steps <= 80, `${session.network.steps} steps before the click on Stop`);
    }
  });

  test(`${kind}: when an epoch is reported, its row is in the history and in the browser`, async () => {
    const session = openSession(kind);
    makeCheap(session);
    const seen = [];
    let breaths = 0;
    let pauses = 0;
    await session.train({
      epochs: 3,
      breathe: async () => { breaths += 1; },
      pause: async () => { pauses += 1; },
      onEpoch: ({ cycle }) => seen.push([cycle, session.history.at(-1)?.epoch, savedValue(kind, session.storage)?.history.at(-1)?.epoch]),
    });
    assert.deepEqual(seen, [[1, 1, 1], [2, 2, 2], [3, 3, 3]]);
    assert.equal(breaths, 30);
    assert.equal(pauses, 2, 'the last epoch needs no pause');
  });

  test(`${kind}: misses() lists the held-out examples that are read wrongly`, async () => {
    const { session } = await fullCycle(kind);
    const wrong = samples.filter((sample) => sample.split === 'validation' && expected.answers[sample.id][0] !== sample.label);
    assert.equal(wrong.length, { mlp: 5, cnn: 0 }[kind]);
    const misses = session.misses();
    assert.deepEqual(misses.map(({ id, label, prediction }) => ({ id, label, prediction })),
      wrong.map(({ id, label }) => ({ id, label, prediction: expected.answers[id][0] })));
    for (const miss of misses) close(miss.confidence, expected.answers[miss.id][1], miss.id);

    const network = create();
    const untrained = samples.filter((sample) => sample.split === 'validation' && network.forward(sample.input).prediction !== sample.label);
    assert.ok(untrained.length > 5);
    assert.deepEqual(openSession(kind).misses().map((miss) => miss.id), untrained.map((sample) => sample.id));
  });

  test(`${kind}: one step from the start gives the numbers of 1.1.0`, () => {
    const session = openSession(kind);
    const { id, label, loss, before, after } = expected.step;
    session.recognize(gallery(id).input, 1);
    const result = session.applyStep(session.planStep(label, { inputVersion: 1 }), { inputVersion: 1 });
    assert.equal(result.label, label);
    close(result.loss, loss, 'loss');
    close(result.before, before, 'probability before');
    close(result.after, after, 'probability after');
    assert.equal(session.prediction.result.probabilities[label], result.after);
  });

  test(`${kind}: a confirmed step equals the same step made apart, bit for bit; planning changes nothing`, () => {
    const session = openSession(kind);
    const apart = fromJSON(JSON.parse(session.exportFile().text));
    const selection = { mlp: { layer: 0, target: 3, source: 120 }, cnn: { kind: 'dense', classId: 5, source: 100 } }[kind];
    const position = { mlp: 3 * 256 + 120, cnn: 5 * 256 + 100 }[kind];
    const weights = (network) => (kind === 'mlp' ? network.layers[0].weights : network.dense.weights);
    for (const [index, id] of ['digit-5-00', 'digit-2-01', 'digit-7-02'].entries()) {
      const { input, label } = gallery(id);
      const drawing = Float32Array.from(input);
      session.recognize(drawing, index);
      drawing.fill(0);
      const before = snapshot(kind, session);
      const request = session.planStep(label, { inputVersion: index, selection });
      assert.deepEqual(snapshot(kind, session), before, 'planStep only calculates');

      const oldWeight = weights(apart)[position];
      apart.applyTrainingStep(apart.prepareTrainingStep(Float32Array.from(input), label, stepRate));
      const result = session.applyStep(request, { inputVersion: index });
      assert.equal(session.network.steps, index + 1);
      assertSameBytes(exportedBytes(kind, session), parameterBytes(kind, apart), `step ${index + 1}`);
      assert.equal(result.change.oldWeight, oldWeight);
      assert.equal(result.change.newWeight, weights(apart)[position]);
      assert.equal(result.saved, true);
      assertStoredCopy(kind, session, 'the step is saved');
    }
    assert.notEqual(parameterBytes(kind, create()).compare(parameterBytes(kind, apart)), 0);
  });

  test(`${kind}: the step that was shown is the one applied, nothing is calculated again`, () => {
    const session = openSession(kind);
    const { network } = session;
    const prepared = [];
    const applied = [];
    const { prepareTrainingStep, applyTrainingStep } = network;
    network.prepareTrainingStep = (...values) => {
      const plan = prepareTrainingStep.apply(network, values);
      prepared.push(plan);
      return plan;
    };
    network.applyTrainingStep = (...values) => {
      applied.push(values);
      return applyTrainingStep.apply(network, values);
    };
    session.recognize(five.input, 1);
    const request = session.planStep(5, { inputVersion: 1 });
    assert.equal(prepared.length, 1, 'the plan is calculated once');
    assert.equal(request.plan, prepared[0]);
    assert.equal(applied.length, 0);

    session.applyStep(request, { inputVersion: 1 });
    assert.equal(prepared.length, 1, 'after planStep nothing is prepared');
    assert.equal(applied.length, 1);
    assert.equal(applied[0][0], request.plan, 'the very same object');
    const { plan } = request;
    const planned = {
      mlp: () => plan.weightsAfter.map((weights, layer) => ({ weights, biases: plan.biasesAfter[layer] })),
      cnn: () => ['conv1', 'conv2', 'dense'].map((name) => plan.parametersAfter[name]),
    }[kind]();
    const numbers = (blocks) => blocks.map(({ weights, biases }) => [Array.from(weights), Array.from(biases)]);
    assert.deepEqual(numbers(NETWORKS[kind].blocks(network)), numbers(planned));
    assert.notDeepEqual(numbers(planned), numbers(NETWORKS[kind].blocks(create())), 'the step does change the weights');
  });

  test(`${kind}: an answer counts only for its own drawing and its own weights`, async () => {
    const file = openSession(kind).exportFile().text;
    const changes = {
      'another drawing': () => 2,
      'a new answer': (session) => { session.recognize(five.input, 1); },
      reset: (session) => { session.reset(); },
      import: (session) => { assert.equal(session.importText(file, session.beginImport()), true); },
      invalidate: (session) => { session.invalidate(); },
      cycle: (session) => { makeCheap(session); return session.train({ ...quick, epochs: 1 }).then(() => undefined); },
    };
    for (const [name, change] of Object.entries(changes)) {
      const session = openSession(kind);
      session.recognize(five.input, 1);
      assert.equal(session.isCurrent(1), true);
      const request = session.planStep(5, { inputVersion: 1 });
      const inputVersion = await change(session) ?? 1;
      const before = snapshot(kind, session);
      assert.throws(() => session.applyStep(request, { inputVersion }), refuses('stepOutdated'), name);
      if (name !== 'a new answer') {
        assert.equal(session.isCurrent(inputVersion), false, name);
        assert.throws(() => session.planStep(5, { inputVersion }), refuses('noAnswer'), name);
      }
      assert.deepEqual(snapshot(kind, session), before, name);
    }
    // No action of the session leaves an answer of older weights behind, so the version is moved by hand.
    const moved = openSession(kind);
    moved.recognize(five.input, 1);
    moved.version += 1;
    assert.equal(moved.isCurrent(1), false);
    assert.throws(() => moved.planStep(5, { inputVersion: 1 }), refuses('noAnswer'));
    const untouched = openSession(kind);
    untouched.recognize(five.input, 1);
    untouched.applyStep(untouched.planStep(5, { inputVersion: 1 }), { inputVersion: 1 });
    assert.equal(untouched.network.steps, 1);
  });

  test(`${kind}: one answer trains the network by one step`, () => {
    const session = openSession(kind);
    assert.throws(() => session.planStep(5, { inputVersion: 1 }), refuses('noAnswer'));
    session.recognize(five.input, 1);
    const first = session.planStep(5, { inputVersion: 1 });
    const second = session.planStep(3, { inputVersion: 1 });
    session.applyStep(first, { inputVersion: 1 });
    const after = snapshot(kind, session);
    assert.equal(after.steps, 1);
    assert.equal(session.isCurrent(1), true, 'the new answer stays on the page');
    assert.throws(() => session.planStep(5, { inputVersion: 1 }), refuses('answerUsed'));
    for (const request of [first, second]) {
      assert.throws(() => session.applyStep(request, { inputVersion: 1 }), { name: 'LabError' });
    }
    assert.deepEqual(snapshot(kind, session), after);

    session.recognize(five.input, 1);
    session.applyStep(session.planStep(5, { inputVersion: 1 }), { inputVersion: 1 });
    assert.equal(session.network.steps, 2);
  });

  test(`${kind}: applying the same plan again is refused as a used answer`, () => {
    const session = openSession(kind);
    session.recognize(five.input, 1);
    const request = session.planStep(5, { inputVersion: 1 });
    session.applyStep(request, { inputVersion: 1 });
    assert.throws(() => session.applyStep(request, { inputVersion: 1 }), refuses('answerUsed'));
  });

  test(`${kind}: peek gives the answer but no right to train`, () => {
    const session = openSession(kind);
    const direct = create().forward(five.input);
    const answer = session.peek(five.input);
    assert.equal(answer.prediction, direct.prediction);
    assert.deepEqual(answer.probabilities, direct.probabilities);
    assert.equal(session.prediction, null);
    assert.throws(() => session.planStep(5, { inputVersion: 1 }), refuses('noAnswer'));

    const shown = session.recognize(five.input, 1);
    session.applyStep(session.planStep(5, { inputVersion: 1 }), { inputVersion: 1 });
    const used = session.prediction;
    assert.notEqual(used, shown);
    session.peek(gallery('digit-2-00').input);
    assert.equal(session.prediction, used);
    assert.throws(() => session.planStep(5, { inputVersion: 1 }), refuses('answerUsed'));
    assert.equal(session.peek(new Float32Array(256)), null);

    const drawing = Float32Array.from(five.input);
    const kept = session.peek(drawing);
    drawing.fill(0);
    const seen = { mlp: () => kept.activations[0], cnn: () => kept.trace.input.data }[kind]();
    assert.equal(pixelKey(seen), pixelKey(five.input), 'the answer keeps its own pixels');
  });

  test(`${kind}: a held-out example never trains the network`, () => {
    const session = openSession(kind);
    session.recognize(heldOut.input, 1);
    const before = snapshot(kind, session);
    assert.throws(() => session.planStep(heldOut.label, { inputVersion: 1, split: 'validation' }), refuses('heldOut'));
    const request = session.planStep(heldOut.label, { inputVersion: 1, split: 'train' });
    assert.throws(() => session.applyStep(request, { inputVersion: 1, split: 'validation' }), refuses('heldOut'));
    assert.deepEqual(snapshot(kind, session), before);
    session.applyStep(request, { inputVersion: 1, split: 'train' });
    assert.equal(session.network.steps, 1);
  });

  test(`${kind}: in recognition mode nothing trains, import and reset work`, async () => {
    const session = openSession(kind);
    session.recognize(five.input, 1);
    const request = session.planStep(5, { inputVersion: 1 });
    session.setMode('training');
    assert.equal(session.isCurrent(1), true, 'the same mode changes nothing');
    session.setMode('recognition');
    assert.equal(session.prediction, null);
    session.recognize(five.input, 1);
    const before = snapshot(kind, session);
    assert.throws(() => session.planStep(5, { inputVersion: 1 }), refuses('frozen'));
    assert.throws(() => session.applyStep(request, { inputVersion: 1 }), refuses('frozen'));
    await assert.rejects(session.train(quick), refuses('frozen'));
    assert.deepEqual(snapshot(kind, session), before);
    assert.equal(session.busy, false);

    const { session: trained } = await fullCycle(kind);
    assert.equal(session.importText(trained.exportFile().text, session.beginImport()), true);
    assert.equal(session.network.steps, 960);
    assert.equal(session.trained, true);
    assert.equal(session.reset(), true);
    assert.equal(session.network.steps, 0);
    assert.equal(session.trained, false);
    assert.equal(session.mode, 'recognition');

    session.recognize(five.input, 1);
    session.setMode('training');
    assert.equal(session.prediction, null, 'an answer given in recognition mode gives no right to train');
    session.recognize(five.input, 1);
    session.applyStep(session.planStep(5, { inputVersion: 1 }), { inputVersion: 1 });
    assert.equal(session.network.steps, 1);
  });

  test(`${kind}: an empty or impossible drawing withdraws the answer`, () => {
    const spoilt = (value) => { const pixels = Float32Array.from(five.input); pixels[0] = value; return pixels; };
    const cases = { empty: new Float32Array(256), NaN: spoilt(NaN), below: spoilt(-0.01), above: spoilt(1.01), short: five.input.slice(1) };
    for (const [name, pixels] of Object.entries(cases)) {
      const session = openSession(kind);
      session.recognize(spoilt(1), 1);
      assert.throws(() => session.recognize(pixels, 1), refuses('emptyInput'), name);
      assert.equal(session.prediction, null, name);
      assert.throws(() => session.planStep(5, { inputVersion: 1 }), refuses('noAnswer'), name);
      assert.equal(session.peek(pixels), null, name);
    }
    const faint = new Float32Array(256);
    faint[100] = 0.01;
    const session = openSession(kind);
    session.recognize(faint, 1);
    assert.equal(session.isCurrent(1), true, 'one faint point is a drawing');
  });

  test(`${kind}: while the cycle runs the other actions are refused as busy`, async () => {
    const session = openSession(kind);
    const file = session.exportFile().text;
    session.recognize(five.input, 1);
    const request = session.planStep(5, { inputVersion: 1 });
    let checked = 0;
    const breathe = async () => {
      if (checked) return;
      checked += 1;
      const before = snapshot(kind, session);
      assert.equal(session.busy, true);
      assert.equal(session.prediction, null);
      assert.throws(() => session.recognize(five.input, 1), refuses('busy'));
      assert.throws(() => session.recognize(new Float32Array(256), 1), refuses('busy'));
      assert.throws(() => session.exportFile(), refuses('busy'));
      assert.throws(() => session.planStep(5, { inputVersion: 1 }), refuses('busy'));
      assert.throws(() => session.applyStep(request, { inputVersion: 1 }), refuses('busy'));
      await assert.rejects(session.train(quick), refuses('busy'));
      assert.equal(session.importText(file, session.beginImport()), false);
      assert.deepEqual(snapshot(kind, session), before);
    };
    assert.equal(await session.train({ epochs: 1, pause: instantly, breathe }), 'done');
    assert.equal(checked, 1);
    assert.equal(session.busy, false);
    assert.equal(session.network.steps, 80);
    session.recognize(five.input, 1);
    session.exportFile();
  });

  test(`${kind}: a stopped cycle keeps and saves exactly what was learned`, async () => {
    // breathe() comes after every 8 steps; pause() after every epoch but the last one of the cycle.
    const points = [
      { name: 'after 8 steps', breath: 1, steps: 8, epochs: 0 },
      { name: 'after 80 steps', breath: 10, steps: 80, epochs: 0 },
      { name: 'after 88 steps', breath: 11, steps: 88, epochs: 1 },
      { name: 'in the first pause', pause: 1, steps: 80, epochs: 1 },
      { name: 'in the last pause', pause: 2, steps: 160, epochs: 2 },
    ];
    for (const { name, breath, pause, steps, epochs } of points) {
      const session = openSession(kind);
      const apart = create();
      watchSteps(session, ({ pixels, label, rate }) => apart.trainExample(pixels, label, rate));
      let breaths = 0;
      let pauses = 0;
      const outcome = await session.train({
        epochs: 3,
        breathe: async () => { breaths += 1; if (breaths === breath) assert.equal(session.stop(), true); },
        pause: async () => { pauses += 1; if (pauses === pause) assert.equal(session.stop(), true); },
      });
      assert.equal(outcome, 'stopped', name);
      assert.equal(session.busy, false, name);
      assert.equal(session.network.steps, steps, name);
      assert.deepEqual(session.history.map((row) => [row.epoch, row.steps]), [[1, 80], [2, 160]].slice(0, epochs), name);
      assertSameBytes(parameterBytes(kind, session.network), parameterBytes(kind, apart), name);
      assertStoredCopy(kind, session, name);
      assert.equal(session.stop(), false, 'nothing to stop any more');
    }
  });

  test(`${kind}: a new cycle may start right after the stop, the old one does not touch it`, async () => {
    const session = openSession(kind);
    makeCheap(session);
    const gate = () => { let open; const promise = new Promise((resolve) => { open = resolve; }); return { promise, open }; };
    const oldGate = gate();
    const newGate = gate();
    const old = session.train({ breathe: () => oldGate.promise });
    assert.equal(session.network.steps, 8);
    assert.equal(session.stop(), true);
    assert.equal(session.busy, false);

    const seen = [];
    const next = session.train({ epochs: 2, pause: instantly, breathe: () => newGate.promise, onEpoch: ({ cycle }) => seen.push(cycle) });
    assert.equal(session.busy, true);
    assert.equal(session.network.steps, 16);
    oldGate.open();
    assert.equal(await old, 'stopped');
    assert.equal(session.busy, true, 'the new cycle still runs');
    assert.equal(session.network.steps, 16);
    newGate.open();
    assert.equal(await next, 'done');
    assert.equal(session.busy, false);
    assert.deepEqual(seen, [1, 2]);
    assert.deepEqual(session.history.map((row) => [row.epoch, row.steps]), [[1, 88], [2, 168]]);
  });

  test(`${kind}: changing the mode or resetting stops the cycle`, async () => {
    const frozen = openSession(kind);
    makeCheap(frozen);
    assert.equal(await frozen.train({ pause: instantly, breathe: async () => { if (frozen.busy) frozen.setMode('recognition'); } }), 'stopped');
    assert.equal(frozen.busy, false);
    assert.equal(frozen.network.steps, 8);
    assert.equal(NETWORKS[kind].stored(savedValue(kind, frozen.storage)).steps, 8);

    const reset = openSession(kind);
    makeCheap(reset);
    assert.equal(await reset.train({ breathe: instantly, pause: async () => { reset.reset(); } }), 'stopped');
    assert.equal(reset.busy, false);
    assert.equal(reset.network.steps, 0);
    assert.deepEqual(reset.history, []);
    assert.equal(reset.storage.getItem(key), null);
  });

  test(`${kind}: an error inside the cycle leaves the session free`, async () => {
    const session = openSession(kind);
    let calls = 0;
    watchSteps(session, () => {
      calls += 1;
      if (calls === 90) throw new RangeError('planted failure');
    });
    const file = session.exportFile().text;
    let ticket;
    const breathe = async () => { ticket = session.beginImport(); };
    await assert.rejects(session.train({ pause: instantly, breathe }), { name: 'RangeError', message: 'planted failure' });
    assert.equal(session.busy, false);
    assert.equal(session.network.steps, 89);
    assert.equal(session.importText(file, ticket), false, 'the file was chosen before the last step');
    assert.deepEqual(session.history.map((row) => row.epoch), [1]);
    assert.equal(session.prediction, null);
    session.recognize(five.input, 1);
    assert.equal(await session.train({ ...quick, epochs: 1 }), 'done');
    assert.deepEqual(session.history.map((row) => [row.epoch, row.steps]), [[1, 80], [2, 169]]);
  });

  test(`${kind}: after an error inside the cycle "saved" tells the truth about the browser copy`, async () => {
    const session = openSession(kind);
    makeCheap(session, () => { if (session.network.steps === 89) throw new RangeError('planted failure'); });
    await assert.rejects(session.train(quick), /planted failure/);
    assert.equal(session.network.steps, 89);
    assertStoredCopy(kind, session, 'the steps before the failure are saved');
  });

  test(`${kind}: the history goes on in the next cycles and keeps the last 100 epochs`, async () => {
    const session = openSession(kind);
    makeCheap(session);
    const numbers = () => session.history.map((row) => row.epoch);
    const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
    await session.train(quick);
    assert.deepEqual(numbers(), range(1, 12));
    await session.train(quick);
    assert.deepEqual(numbers(), range(1, 24));

    await session.train({ pause: instantly, breathe: async () => { session.stop(); } });
    assert.deepEqual(numbers(), range(1, 24), 'a partial epoch has no number');
    makeReal(session);
    teachFive(session);
    assert.deepEqual(numbers(), range(1, 24), 'a single step has no number');
    makeCheap(session);
    await session.train({ ...quick, epochs: 1 });
    assert.deepEqual(session.history.at(-1), { epoch: 25, steps: 24 * 80 + 8 + 1 + 80, loss: 0.5, trainAccuracy: 0.5, validationAccuracy: 0.5 });

    await session.train({ ...quick, epochs: 75 });
    assert.deepEqual(numbers(), range(1, 100));
    await session.train({ ...quick, epochs: 1 });
    assert.deepEqual(numbers(), range(2, 101));

    const reopened = openSession(kind, session.storage);
    assert.deepEqual(reopened.history, session.history);
    makeCheap(reopened);
    await reopened.train(quick);
    assert.deepEqual(reopened.history.map((row) => row.epoch), range(14, 113));

    const file = reopened.exportFile().text;
    assert.equal(reopened.importText(file, reopened.beginImport()), true);
    assert.deepEqual(reopened.history, []);
    assert.deepEqual(savedValue(kind, reopened.storage).history, []);
    makeCheap(reopened);
    await reopened.train({ ...quick, epochs: 2 });
    assert.deepEqual(reopened.history.map((row) => row.epoch), [1, 2]);
    reopened.reset();
    assert.deepEqual(reopened.history, []);
    assert.deepEqual(openSession(kind, reopened.storage).history, []);
  });

  test(`${kind}: a damaged history does not cost the weights`, () => {
    const network = create();
    network.trainExample(five.input, 5, 0.03);
    const good = { epoch: 1, steps: 1, loss: 1.5, trainAccuracy: 0.25, validationAccuracy: 0.2 };
    const open = (history) => {
      const storage = new MemoryStorage();
      storage.setItem(key, JSON.stringify(kind === 'mlp' ? { ...network.toJSON(), history } : { model: network.toJSON(), history }));
      return openSession(kind, storage);
    };
    for (const [history, rows] of [['broken', []], [{ 0: good }, []], [null, []], [[null, { ...good, loss: 'much' }, good, { ...good, epoch: 2, steps: 80 }], [good]]]) {
      const session = open(history);
      assert.equal(session.loadError, null);
      assertSameBytes(parameterBytes(kind, session.network), parameterBytes(kind, network), 'weights');
      assert.deepEqual(session.history, rows);
    }
  });

  test(`${kind}: a damaged saved network is reported, replaced by a random one and not erased`, () => {
    const text = JSON.stringify(NETWORKS[kind].stored({ ...create().toJSON(), model: create().toJSON() }));
    const huge = create();
    NETWORKS[kind].blocks(huge)[0].weights[0] = 2e6;
    const cases = { 'cut off': text.slice(0, -20), 'no network': '{}', version: text.replace('"version":1', '"version":9'), 'dangerous weight': JSON.stringify(huge.toJSON()) };
    for (const [name, damaged] of Object.entries(cases)) {
      const storage = new MemoryStorage();
      storage.setItem(key, damaged);
      const session = openSession(kind, storage);
      refuses('savedModelDamaged')(session.loadError);
      assertSameBytes(parameterBytes(kind, session.network), parameterBytes(kind, create()), name);
      assert.equal(session.network.steps, 0, name);
      assert.deepEqual(session.history, [], name);
      session.recognize(five.input, 1);
      session.planStep(5, { inputVersion: 1 });
      assert.equal(storage.getItem(key), damaged, name);
      session.reset();
      assert.equal(session.loadError, null, name);
      assert.equal(storage.getItem(key), null, name);

      storage.setItem(key, damaged);
      const replaced = openSession(kind, storage);
      refuses('savedModelDamaged')(replaced.loadError);
      assert.equal(replaced.importText(text, replaced.beginImport()), true, name);
      assert.equal(replaced.loadError, null, `${name}: a file from the reader replaces the damaged copy`);
      assertStoredCopy(kind, replaced, name);
    }
    const intact = new MemoryStorage();
    intact.setItem(key, text);
    assert.equal(openSession(kind, intact).loadError, null);
    assert.equal(openSession(kind).loadError, null, 'nothing saved yet is not damage');
  });

  test(`${kind}: without a working storage the lab goes on and says that nothing is saved`, async () => {
    const throwing = (method) => Object.assign(new MemoryStorage(), { [method]: () => { throw new Error('QuotaExceededError'); } });
    const storages = {
      none: null, 'getItem throws': throwing('getItem'), 'setItem throws': throwing('setItem'),
      'setItem keeps the old value': Object.assign(new MemoryStorage(), { setItem: () => {} }),
    };
    for (const [name, storage] of Object.entries(storages)) {
      const session = openSession(kind, storage);
      assert.equal(session.loadError?.code, name === 'getItem throws' ? 'savedModelUnreadable' : undefined, name);
      assert.equal(session.trouble, null, `${name}: nothing to save yet`);
      assert.equal(teachFive(session).saved, false, name);
      assert.equal(session.saved, false, name);
      assert.equal(session.trouble, 'notSaved', name);
      assert.equal(session.network.steps, 1, name);
      makeCheap(session);
      assert.equal(await session.train({ ...quick, epochs: 1 }), 'done', name);
      assert.equal(session.saved, false, name);
      assert.equal(session.history.length, 1, name);
      const file = session.exportFile().text;
      assert.equal(session.importText(file, session.beginImport()), true, name);
      assert.equal(session.saved, false, name);
      assert.equal(session.trouble, 'notSaved', name);
      assert.equal(session.network.steps, 81, name);
    }
  });

  test(`${kind}: a browser that keeps nothing has nothing to delete`, () => {
    const session = openSession(kind, null);
    teachFive(session);
    assert.equal(session.reset(), true);
    assert.equal(session.saved, true);
    assert.equal(session.trouble, null);
  });

  test(`${kind}: a copy that cannot be read is not taken for an empty place`, () => {
    const storage = new MemoryStorage();
    const earlier = openSession(kind, storage);
    teachFive(earlier);
    teachFive(earlier);
    const kept = storage.getItem(key);
    const read = storage.getItem;
    storage.getItem = () => { throw new Error('SecurityError'); };
    const session = openSession(kind, storage);
    refuses('savedModelUnreadable')(session.loadError);
    assert.equal(session.network.steps, 0);
    assert.equal(teachFive(session).saved, false);
    assert.equal(session.trouble, 'notSaved');
    assert.equal(storage.map.get(key), kept, 'nothing is written over a copy the page cannot see');
    assert.equal(session.reset(), false);
    assert.equal(session.trouble, 'notRemoved');
    assert.equal(storage.map.get(key), kept, 'nor is it deleted');

    storage.getItem = read;
    assert.equal(teachFive(session).saved, false);
    assert.equal(session.trouble, 'conflict', 'now the reader can choose');
    assert.equal(storage.getItem(key), kept);
  });

  test(`${kind}: two tabs do not overwrite each other's network`, async () => {
    const file = JSON.stringify(create().toJSON());
    const actions = {
      step: (session) => teachFive(session),
      cycle: (session) => { makeCheap(session); return session.train({ ...quick, epochs: 1 }); },
      'stopped cycle': (session) => { makeCheap(session); return session.train({ pause: instantly, breathe: async () => { session.stop(); } }); },
      import: (session) => session.importText(file, session.beginImport()),
      reset: (session) => session.reset(),
    };
    for (const [name, act] of Object.entries(actions)) {
      const storage = new MemoryStorage();
      const tab = openSession(kind, storage);
      const other = openSession(kind, storage);
      for (let step = 0; step < 3; step += 1) teachFive(other);
      const kept = storage.getItem(key);
      await act(tab);
      const { steps } = tab.network;
      assert.equal(storage.getItem(key), kept, name);
      assert.equal(tab.trouble, 'conflict', name);
      assert.equal(tab.saved, false, name);
      assert.equal(other.saved, true, name);

      // The reader keeps the network of this tab, and the other tab learns about it.
      assert.equal(tab.save({ force: true }), true, name);
      assert.equal(tab.trouble, null, name);
      assertStoredCopy(kind, tab, name);
      other.lookAgain();
      assert.equal(other.trouble, 'conflict', name);
      assert.equal(other.saved, false, name);
      const [mine, before] = [storage.getItem(key), parameterBytes(kind, other.network)];
      teachFive(other);
      assert.equal(storage.getItem(key), mine, `${name}: the other tab does not overwrite either`);
      assertSameBytes(parameterBytes(kind, tab.network), exportedBytes(kind, tab), name);
      assert.ok(!before.equals(parameterBytes(kind, other.network)));
      assert.equal(tab.network.steps, steps, name);
    }
  });

  test(`${kind}: the reader may take the network of the other tab`, async () => {
    const storage = new MemoryStorage();
    const tab = openSession(kind, storage);
    const other = openSession(kind, storage);
    makeCheap(other);
    await other.train({ ...quick, epochs: 2 });
    teachFive(tab);
    assert.equal(tab.trouble, 'conflict');
    const { version } = tab;
    assert.equal(tab.adopt(), true);
    assert.equal(tab.network.steps, 160);
    assert.deepEqual(tab.history, other.history);
    assertStoredCopy(kind, tab, 'the page shows what the browser keeps');
    assert.equal(tab.trouble, null);
    assert.ok(tab.version > version);
    assert.throws(() => tab.planStep(5, { inputVersion: 1 }), refuses('noAnswer'));
    assert.equal(teachFive(tab).saved, true, 'the next step is saved as usual');
    assert.equal(tab.network.steps, 161);
  });

  test(`${kind}: a refused exchange of networks changes nothing`, async () => {
    const storage = new MemoryStorage();
    const tab = openSession(kind, storage);
    teachFive(tab);
    storage.setItem(key, '{"version":1');
    tab.lookAgain();
    assert.equal(tab.trouble, 'conflict');
    const before = snapshot(kind, tab);
    assert.throws(() => tab.adopt(), refuses('savedModelDamaged'));
    assert.deepEqual(snapshot(kind, tab), before);
    teachFive(tab);
    assert.equal(tab.trouble, 'conflict', 'the damaged copy is still not ours to replace');

    makeCheap(tab);
    let checked = 0;
    await tab.train({ epochs: 1, pause: instantly, breathe: async () => { checked += 1; assert.throws(() => tab.adopt(), refuses('busy')); } });
    assert.equal(checked, 10);

    storage.removeItem(key);
    assert.equal(tab.adopt(), false, 'the other network is gone');
    assert.equal(tab.network.steps, 82);
    assertStoredCopy(kind, tab, 'so this one is saved');
  });

  test(`${kind}: news from another tab`, () => {
    const storage = new MemoryStorage();
    const tab = openSession(kind, storage);
    const other = openSession(kind, storage);
    teachFive(other);
    tab.lookAgain();
    assert.equal(tab.trouble, null, 'an untrained network has nothing to lose');
    assert.equal(tab.saved, true);
    other.lookAgain();
    assert.equal(other.saved, true, 'its own copy is no news');
    assert.equal(other.trouble, null);

    storage.removeItem(key);
    other.lookAgain();
    assert.equal(other.saved, false, 'the copy is gone');
    assert.equal(other.trouble, null, 'but nothing of another tab lies there');
    assert.equal(teachFive(other).saved, true);

    const [, twin] = [teachFive(tab), openSession(kind, new MemoryStorage())];
    assert.equal(tab.trouble, 'conflict');
    teachFive(twin);
    storage.setItem(key, twin.storage.getItem(key));
    assert.equal(tab.save(), true, 'the same network in the browser is no conflict');
  });

  test(`${kind}: of two tabs that save at the same moment the one that has lost its place learns about it`, () => {
    const storage = new MemoryStorage();
    const [first, second] = [openSession(kind, storage), openSession(kind, storage)];
    // Both have looked at the storage before either of them writes: the second does all its work while the first is looking.
    const read = storage.getItem;
    storage.getItem = function getItem(name) {
      storage.getItem = read;
      const found = read.call(this, name);
      teachFive(second);
      teachFive(second);
      return found;
    };
    teachFive(first);
    assertStoredCopy(kind, first, 'the last to write is in the storage');
    // Then the browser tells each of them about the writing of the other.
    first.lookAgain();
    second.lookAgain();
    assert.deepEqual([first.saved, first.trouble], [true, null]);
    assert.deepEqual([second.saved, second.trouble], [false, 'conflict'], 'the network is not lost: it is here, and the reader is asked');
    assert.equal(second.network.steps, 2);
    assert.equal(second.save({ force: true }), true);
    assertStoredCopy(kind, second, 'the reader has kept it');
  });

  test(`${kind}: when the browser does not let the page look again, the copy no longer counts as safe`, () => {
    const storage = new MemoryStorage();
    const read = storage.getItem;
    const silent = () => { throw new Error('SecurityError'); };
    const tab = openSession(kind, storage);
    teachFive(tab);
    assert.equal(tab.saved, true);
    // Another tab has reset this network, and at this very moment the storage does not answer.
    storage.removeItem(key);
    storage.getItem = silent;
    tab.lookAgain();
    assert.deepEqual([tab.saved, tab.trouble], [false, null]);
    assert.equal(tab.save(), false);
    assert.equal(tab.trouble, 'notSaved');
    storage.getItem = read;
    assert.equal(tab.save(), true);
    assertStoredCopy(kind, tab, 'saved again as soon as the storage answers');

    const other = openSession(kind, new MemoryStorage());
    teachFive(other);
    teachFive(other);
    storage.setItem(key, other.storage.getItem(key));
    tab.lookAgain();
    assert.equal(tab.trouble, 'conflict');
    storage.getItem = silent;
    tab.lookAgain();
    assert.equal(tab.trouble, 'conflict', 'the choice between two networks stays');
    const untrained = openSession(kind, new MemoryStorage());
    untrained.storage.getItem = silent;
    untrained.lookAgain();
    assert.equal(untrained.saved, true, 'a network that has learned nothing has nothing to lose');
  });

  test(`${kind}: a step to weights that are too large is refused, and the network stays usable`, async () => {
    // All ten answers lie at the very edge of the range, so a step towards any of them leads over it.
    const network = create();
    const last = NETWORKS[kind].blocks(network)[2];
    last.weights.fill(0);
    last.biases.fill(1e6);
    const session = openSession(kind);
    assert.equal(session.importText(JSON.stringify(network.toJSON()), session.beginImport()), true);
    session.recognize(five.input, 1);
    const before = snapshot(kind, session);
    assert.throws(() => session.planStep(3, { inputVersion: 1 }), refuses('stepRange'));
    assert.deepEqual(snapshot(kind, session), before);

    await assert.rejects(session.train(quick), refuses('stepRange'));
    assert.equal(session.busy, false);
    assert.equal(session.network.steps, 0);
    assertStoredCopy(kind, session, 'the network stays as it was');
    assert.equal(openSession(kind, session.storage).loadError, null, 'and the saved copy opens');
    session.reset();
    teachFive(session);
    assert.equal(session.network.steps, 1);
  });

  test(`${kind}: the numbers of an epoch and the list of misread examples are of the same weights`, async () => {
    const session = openSession(kind);
    const seen = [];
    await session.train({ ...quick, epochs: 3, onEpoch: ({ metrics }) => seen.push([metrics, structuredClone(session.misses())]) });
    assert.equal(seen.length, 3);
    for (const [metrics, misses] of seen) {
      assert.deepEqual(metrics.misses, misses);
      close(metrics.validation.accuracy, 1 - misses.length / 20, 'accuracy');
    }
    assert.notDeepEqual(seen[0][1], seen[2][1], 'the list changes as the network learns');
  });

  test(`${kind}: once the storage works again the network is saved`, () => {
    const storage = new MemoryStorage();
    let full = true;
    storage.setItem = (name, value) => { if (full) throw new Error('QuotaExceededError'); storage.map.set(name, value); };
    const session = openSession(kind, storage);
    const step = () => { session.recognize(five.input, 1); return session.applyStep(session.planStep(5, { inputVersion: 1 }), { inputVersion: 1 }).saved; };
    assert.equal(step(), false);
    full = false;
    assert.equal(step(), true);
    assertStoredCopy(kind, session, 'both steps are in the browser');
  });

  test(`${kind}: a file that comes too late changes nothing`, async () => {
    const { session: trained } = await fullCycle(kind);
    const file = trained.exportFile().text;
    const step = (session) => { session.recognize(five.input, 1); session.applyStep(session.planStep(5, { inputVersion: 1 }), { inputVersion: 1 }); };
    const events = {
      step, reset: (session) => session.reset(), 'second file': (session) => session.beginImport(),
      cycle: (session) => { makeCheap(session); return session.train({ ...quick, epochs: 1 }); },
    };
    for (const [name, happen] of Object.entries(events)) {
      const session = openSession(kind);
      const ticket = session.beginImport();
      await happen(session);
      const before = snapshot(kind, session);
      assert.equal(session.importText(file, ticket), false, name);
      assert.equal(session.importText('not a model', ticket), false, `${name}: a late file is not even read`);
      assert.deepEqual(snapshot(kind, session), before, name);
    }
    const session = openSession(kind);
    const first = session.beginImport();
    const second = session.beginImport();
    assert.equal(session.importText(file, first), false);
    session.recognize(five.input, 7);
    assert.equal(session.importText(file, second), true, 'a new drawing does not cancel the import');
    assert.equal(session.prediction, null);
    assertSameBytes(parameterBytes(kind, session.network), parameterBytes(kind, trained.network), 'imported weights');
    assertStoredCopy(kind, session, 'the imported network is saved');
    assert.equal(session.importText(file, second), false, 'one ticket serves once');
  });

  test(`${kind}: a refused file changes nothing`, async () => {
    const edit = (change) => { const value = create().toJSON(); change(value); return JSON.stringify(value); };
    const floats = (length, value) => { const array = new Float32Array(length); array[1] = value; return Buffer.from(array.buffer).toString('base64'); };
    const files = {
      mlp: () => ({
        modelIsConvolutional: [JSON.stringify(new CnnNetwork().toJSON())],
        modelVersion: [edit((value) => { value.version = 2; }), 'null'],
        modelShape: [edit((value) => { value.sizes = [256, 16, 10]; value.layers.pop(); }), edit((value) => { value.layers[0].weights = floats(8, 0); }),
          JSON.stringify(new DigitNetwork({ sizes: [256, 12, 16, 10] }).toJSON())],
        modelSteps: [edit((value) => { value.steps = -1; }), edit((value) => { value.steps = 1.5; })],
        modelNumbers: [edit((value) => { value.layers[0].biases = floats(16, NaN); }), edit((value) => { value.layers[1].weights = floats(16 * 12, Infinity); })],
        modelData: [edit((value) => { value.layers[0].weights = '?'; })],
        modelRange: [edit((value) => { value.layers[0].weights = floats(256 * 16, 2e6); })],
      }),
      cnn: () => ({
        modelIsConnected: [JSON.stringify(new DigitNetwork().toJSON())],
        modelVersion: [edit((value) => { value.version = 2; }), edit((value) => { value.kind = 'cnn32'; })],
        modelShape: [edit((value) => { value.parameters.conv1.weights.pop(); }), edit((value) => { delete value.parameters.dense; }),
          edit((value) => { value.parameters.conv2.biases[3] = NaN; })],
        modelSteps: [edit((value) => { value.steps = -1; }), edit((value) => { value.steps = '8'; })],
        modelRange: [edit((value) => { value.parameters.dense.weights[7] = 2e6; })],
      }),
    }[kind]();
    files.modelNotJson = ['{"version":1', ''];

    const session = openSession(kind);
    makeCheap(session);
    await session.train({ ...quick, epochs: 2 });
    session.recognize(five.input, 1);
    const before = snapshot(kind, session);
    assert.equal(before.history.length, 2);
    for (const [code, texts] of Object.entries(files)) {
      for (const text of texts) {
        assert.throws(() => session.importText(text, session.beginImport()), refuses(code), `${code}: ${text.slice(0, 80)}`);
        assert.deepEqual(snapshot(kind, session), before, code);
        assert.equal(session.isCurrent(1), true, code);
      }
    }
    const ticket = session.beginImport();
    assert.throws(() => session.importText('{', ticket), refuses('modelNotJson'));
    assert.equal(session.importText(edit((value) => { value.steps = 8; }), ticket), true);
    assert.equal(session.network.steps, 8);
  });

  test(`${kind}: reset gives the first weights back and removes the saved copy`, async () => {
    const session = openSession(kind);
    session.storage.setItem(OLD_HISTORY_KEY, '[]');
    session.storage.setItem('someone-else', 'stays');
    makeCheap(session);
    await session.train({ ...quick, epochs: 1 });
    assert.notEqual(session.storage.getItem(key), null);
    assert.equal(session.reset(), true);
    assert.equal(session.saved, true);
    assert.equal(session.network.steps, 0);
    assertSameBytes(parameterBytes(kind, session.network), parameterBytes(kind, create()), 'first weights');
    assert.equal(session.storage.getItem(key), null);
    // The old separate history belonged to the first network only.
    assert.equal(session.storage.getItem(OLD_HISTORY_KEY), kind === 'mlp' ? null : '[]');
    assert.equal(session.storage.getItem('someone-else'), 'stays');

    const half = openSession(kind);
    half.save();
    half.storage.setItem(OLD_HISTORY_KEY, '[]');
    const { map } = half.storage;
    half.storage.removeItem = (name) => { if (name !== key) map.delete(name); };
    assert.equal(half.reset(), false);
    assert.equal(half.storage.getItem(OLD_HISTORY_KEY), kind === 'mlp' ? null : '[]', 'one key that stays does not keep the others');

    const stubborn = openSession(kind);
    stubborn.save();
    stubborn.storage.removeItem = () => {};
    assert.equal(stubborn.reset(), false);
    assert.equal(stubborn.saved, false);
  });

  test(`${kind}: the exported file opens as the same network`, async () => {
    const { session } = await fullCycle(kind);
    const { name, text } = session.exportFile();
    assert.equal(name, { mlp: 'digit-lab-model-960.json', cnn: 'digit-lab-cnn-960.json' }[kind]);
    const restored = fromJSON(JSON.parse(text));
    assert.equal(restored.steps, 960);
    assertSameBytes(parameterBytes(kind, restored), parameterBytes(kind, session.network), 'exported weights');

    assert.equal(session.history.length, 12);
    assert.deepEqual(Object.keys(JSON.parse(text)).sort(), { mlp: ['layers', 'sizes', 'steps', 'version'], cnn: ['kind', 'parameters', 'seed', 'steps', 'version'] }[kind],
      'only the network goes into the file, as in 1.1.0');
    const reader = openSession(kind);
    const withHistory = JSON.stringify({ ...JSON.parse(text), history: session.history });
    assert.equal(reader.importText(withHistory, reader.beginImport()), true);
    assert.deepEqual(reader.history, [], 'a history from a file is not taken');

    assert.equal(session.model.sizeLimit, { mlp: 5_242_880, cnn: 2_097_152 }[kind]);
    assert.ok(text.length < session.model.sizeLimit);
  });
}

test('networks saved by 1.1.0 open with their weights and history', () => {
  const storage = new MemoryStorage();
  const mlp = new DigitNetwork();
  const cnn = new CnnNetwork();
  for (const network of [mlp, cnn]) for (const id of ['digit-5-00', 'digit-2-01']) network.trainExample(gallery(id).input, gallery(id).label, 0.03);
  storage.setItem(MLP_KEY, JSON.stringify({ ...mlp.toJSON(), history: [{ epoch: 1, steps: 2, loss: 2.25, trainAccuracy: 0.125, validationAccuracy: 0.1 }] }));
  storage.setItem(CNN_KEY, JSON.stringify({ model: cnn.toJSON(), history: [{ epoch: 1, steps: 2, loss: 2.5, train: 0.25, validation: 0.15 }] }));
  const first = openSession('mlp', storage);
  const second = openSession('cnn', storage);
  assert.equal(first.loadError, null);
  assert.equal(second.loadError, null);
  assert.equal(first.network.steps, 2);
  assert.equal(second.network.steps, 2);
  assertSameBytes(parameterBytes('mlp', first.network), parameterBytes('mlp', mlp), 'mlp');
  assertSameBytes(parameterBytes('cnn', second.network), parameterBytes('cnn', cnn), 'cnn');
  assert.deepEqual(first.history, [{ epoch: 1, steps: 2, loss: 2.25, trainAccuracy: 0.125, validationAccuracy: 0.1 }]);
  assert.deepEqual(second.history, [{ epoch: 1, steps: 2, loss: 2.5, trainAccuracy: 0.25, validationAccuracy: 0.15 }]);

  storage.setItem(CNN_KEY, JSON.stringify(cnn.toJSON()));
  const bare = openSession('cnn', storage);
  assert.equal(bare.loadError, null);
  assertSameBytes(parameterBytes('cnn', bare.network), parameterBytes('cnn', cnn), 'cnn without a wrapper');
  assert.deepEqual(bare.history, []);
});

test('the two networks share a storage and do not touch each other', async () => {
  const storage = new MemoryStorage();
  const sessions = { mlp: openSession('mlp', storage), cnn: openSession('cnn', storage) };
  for (const kind of KINDS) {
    sessions[kind].recognize(five.input, 1);
    sessions[kind].applyStep(sessions[kind].planStep(5, { inputVersion: 1 }), { inputVersion: 1 });
  }
  for (const [kind, other] of [['mlp', 'cnn'], ['cnn', 'mlp']]) {
    const session = sessions[kind];
    const before = snapshot(other, sessions[other]);
    const unchanged = (action) => {
      assert.deepEqual(snapshot(other, sessions[other]), before, `${action} of ${kind}`);
      assert.equal(sessions[other].busy, false);
      assert.equal(sessions[other].isCurrent(1), true);
    };
    const file = session.exportFile().text;
    await session.train({ epochs: 1, pause: instantly, breathe: async () => unchanged('training') });
    unchanged('training');
    assert.equal(session.importText(file, session.beginImport()), true);
    unchanged('import');
    session.setMode('recognition');
    assert.equal(sessions[other].mode, 'training');
    session.reset();
    unchanged('reset');
    session.setMode('training');
    session.recognize(five.input, 1);
    session.applyStep(session.planStep(5, { inputVersion: 1 }), { inputVersion: 1 });
  }
});

test('a cycle needs examples', async () => {
  const session = new ModelSession('mlp');
  await assert.rejects(session.train(quick), refuses('noExamples'));
  assert.equal(session.busy, false);
  session.setSamples(samples);
  assert.equal(await session.train({ ...quick, epochs: 1 }), 'done');
});
