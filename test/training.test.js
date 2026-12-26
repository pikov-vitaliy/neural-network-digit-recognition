import './support/shared-imports.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareGalleryPixels } from '../src/shared/image.js';
import { generateDataset } from '../scripts/generate-samples.js';

const { ModelSession } = await import('../public/js/model-session.js');

test('12 deterministic epochs on canonical gallery inputs reduce loss and reach at least 60% validation accuracy', async () => {
  const session = new ModelSession('mlp');
  session.setSamples(generateDataset().map((sample) => ({ ...sample, input: prepareGalleryPixels(sample.pixels) })));
  const initial = session.metrics();
  assert.equal(await session.train({ pause: async () => {}, breathe: async () => {} }), 'done');
  // Measured anew from the weights: the numbers of the history are not taken on trust.
  const { training, validation } = session.metrics();
  assert.equal(session.network.steps, 960);
  assert.ok(training.loss < initial.training.loss, `loss must decrease: ${initial.training.loss} → ${training.loss}`);
  assert.ok(validation.accuracy >= 0.6, `validation accuracy is ${validation.accuracy}`);
  console.log(JSON.stringify({ initialLoss: initial.training.loss, finalLoss: training.loss, trainAccuracy: training.accuracy, validationAccuracy: validation.accuracy, steps: session.network.steps }));
});
