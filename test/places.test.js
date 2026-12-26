import './support/shared-imports.js';
import './support/fake-page.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { placeCnn, spreadLabels } = await import('../public/js/cnn-view.js');
const { placeNetwork } = await import('../public/js/network-view.js');

const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message}: ${actual}, expected ${expected}`);

/* The names over the stages of the convolutional network */

test('a name stands over the middle of its column when there is room', () => {
  assert.deepEqual(spreadLabels([{ center: 50, size: 40 }, { center: 150, size: 60 }], 300, 5), [30, 120]);
  assert.deepEqual(spreadLabels([{ center: 50, size: 40 }, { center: 105, size: 60 }], 300, 5), [30, 75], 'just enough room');
});

test('names that would touch each other move apart by the same amount', () => {
  assert.deepEqual(spreadLabels([{ center: 100, size: 40 }, { center: 110, size: 40 }], 300, 10), [60, 110]);
  // Three in one place: the middle one does not move.
  assert.deepEqual(spreadLabels([{ center: 100, size: 20 }, { center: 100, size: 20 }, { center: 100, size: 20 }], 300, 4), [66, 90, 114]);
});

test('names stay inside the picture', () => {
  assert.deepEqual(spreadLabels([{ center: 5, size: 40 }, { center: 295, size: 30 }], 300, 5), [0, 270]);
  assert.deepEqual(spreadLabels([{ center: 5, size: 40 }, { center: 20, size: 40 }], 300, 5), [0, 45]);
  assert.deepEqual(spreadLabels([], 300, 5), []);
});

test('any names keep their order and their distance', () => {
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let round = 0; round < 300; round += 1) {
    const labels = Array.from({ length: 7 }, () => ({ center: random() * 500, size: 10 + random() * 40 })).sort((a, b) => a.center - b.center);
    const lefts = spreadLabels(labels, 500, 6);
    lefts.forEach((left, index) => {
      const { center, size } = labels[index];
      assert.ok(left >= -1e-9 && left + size <= 500 + 1e-9, `round ${round}: name ${index} is outside`);
      if (index) assert.ok(left >= lefts[index - 1] + labels[index - 1].size + 6 - 1e-9, `round ${round}: names ${index - 1} and ${index} touch`);
      // A name that has free room on both sides has no reason to stand aside.
      const free = left > 1e-6 && left + size < 500 - 1e-6 &&
        (!index || left > lefts[index - 1] + labels[index - 1].size + 6 + 1e-6) && (index === 6 || left + size + 6 < lefts[index + 1] - 1e-6);
      if (free) near(left + size / 2, center, `round ${round}: name ${index}`);
    });
  }
});

/* The columns of the convolutional network */

for (const [name, width, rows] of [['a phone', 16, null], ['a tablet', 24, null], ['a wide page', 40, null], ['next to the rows of the answer', 31, Array.from({ length: 10 }, (_, row) => 100 + row * 30)]]) {
  test(`the stages stand in their order and inside the picture: ${name}`, () => {
    const unit = 20;
    const place = placeCnn({ width: width * unit, height: 21 * unit, unit, rows });
    const columns = ['input', 'conv1', 'pool1', 'conv2', 'pool2', 'flat', 'output'].map((stage) => place[stage]);
    const gaps = columns.slice(1).map((column, index) => column.x - columns[index].x - columns[index].w);
    for (const gap of gaps) assert.ok(gap > 0.3 * unit, `a gap of ${gap} pixels`);
    for (const gap of gaps.slice(1, 5)) near(gap, gaps[0], 'the gaps are equal');
    if (rows) assert.ok(gaps[5] >= 1.6 * gaps[0] - 1e-6);
    else near(gaps[5], 1.6 * gaps[0], 'the lines to the answer have more room');
    assert.ok(columns[0].x >= -1e-6 && columns[6].x + columns[6].w <= width * unit + 1e-6);
    if (rows) assert.deepEqual([place.output.x, place.output.own, place.output.rows[3]], [width * unit, false, { digit: 4, y: 190 }]);
    else assert.equal(place.output.own, true);
    for (const [stage, count, shape] of [['input', 1, 16], ['conv1', 8, 16], ['pool1', 8, 8], ['conv2', 16, 8], ['pool2', 16, 4]]) {
      const { maps, x, w } = place[stage];
      assert.equal(maps.length, count);
      for (const map of maps) {
        near(map.cell * shape, map.side, stage);
        assert.ok(map.x >= x - 1e-6 && map.x + map.side <= x + w + 1e-6 && map.y >= 0 && map.y + map.side <= 21 * unit, `${stage}: a map is outside of its column`);
      }
    }
    near(place.flat.step * 256, place.flat.h, 'the row of 256 numbers');
  });
}

/* The fully connected network */

for (const [name, width, height, rows] of [['a phone', 18, 34, null], ['a wide page', 40, 21, null], ['next to the rows of the answer', 31, 21, Array.from({ length: 10 }, (_, row) => 100 + row * 30)]]) {
  test(`a line enters a neuron at its near edge and leaves behind the bar of its signal: ${name}`, () => {
    const unit = 20;
    const { flow, nodes, ownAnswers } = placeNetwork({ width: width * unit, height: height * unit, unit, rows });
    assert.deepEqual([flow, ownAnswers], [name === 'a phone' ? 'y' : 'x', !rows]);
    const [start, size, along] = flow === 'x' ? ['x', 'w', 0] : ['y', 'h', 1];
    let seen = 0;
    for (const layer of [1, 2]) {
      for (const item of nodes[layer]) {
        near(item.in[along], item[start], 'the near edge');
        near(item.out[along], item.bar[start] + item.bar[size], 'the end of the bar');
        assert.ok(item.out[along] > item[start] + item[size], 'the bar is behind the picture');
        for (const next of nodes[layer + 1]) assert.ok(next.in[along] > item.out[along], 'the next layer is further on');
        seen += 1;
      }
    }
    assert.equal(seen, 28);
  });
}
