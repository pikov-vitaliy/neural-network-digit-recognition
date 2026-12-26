import test from 'node:test';
import assert from 'node:assert/strict';
import { hasDrawableInput } from '../public/js/lab-state.js';

test('empty and invalid inputs cannot be published as digit predictions', () => {
  assert.equal(hasDrawableInput(new Float32Array(256)), false);
  const pixels = new Float32Array(256);
  pixels[128] = 1;
  assert.equal(hasDrawableInput(pixels), true);
  pixels[128] = NaN;
  assert.equal(hasDrawableInput(pixels), false);
});

test('drawing input rejects values outside the canonical zero-to-one range', () => {
  const pixels = new Float32Array(256);
  pixels[120] = 1;
  pixels[121] = -1;
  assert.equal(hasDrawableInput(pixels), false);
  pixels[121] = 2;
  assert.equal(hasDrawableInput(pixels), false);
});
