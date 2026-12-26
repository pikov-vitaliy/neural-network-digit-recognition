import './support/shared-imports.js';
import { FakeContext, FakeNode, page } from './support/fake-page.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { digitsOf, EpochChart, niceTop, separate } = await import('../public/js/charts.js');
const { SumTable } = await import('../public/js/sum-table.js');
const { createPixelDigit } = await import('../public/js/pixel-digit.js');
const { StageCanvas, largest, paintAnswerRow, paintMap, paintShare, readColors, styleLine } = await import('../public/js/stage-canvas.js');

const event = (type, fields = {}) => Object.assign(new Event(type), fields);
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual}, expected ${expected}`);

/* The charts */

test('the axis has round steps and its top is not below the data', () => {
  for (const [maximum, lines, top] of [[2.3, 8, 4], [8, 8, 8], [8.01, 8, 16], [0.8, 8, 0.8], [1.7, 8, 2], [0.03, 8, 0.04], [150, 4, 200], [35, 4, 40], [3, 4, 4], [0.3, 3, 0.3]]) {
    near(niceTop(maximum, lines), top, `${maximum} in ${lines} lines`);
  }
  // 0.00002 / 8 is a round step already, but in binary fractions it comes out a hair larger.
  assert.ok(niceTop(0.00002, 8) < 0.000021, 'a round top is not doubled by the rounding error');
  for (const empty of [0, -1, NaN]) assert.equal(niceTop(empty, 8), 1);
  for (let maximum = 0.0007; maximum < 5000; maximum *= 1.13) {
    const top = niceTop(maximum, 8);
    assert.ok(top >= maximum * (1 - 1e-9) && top <= maximum * 2.5, `${maximum} under ${top}`);
  }
});

test('two names keep their distance and their order', () => {
  assert.deepEqual(separate([100, 150], 20), [100, 150]);
  assert.deepEqual(separate([100, 120], 20), [100, 120], 'just far enough');
  assert.deepEqual(separate([100, 104], 20), [92, 112]);
  assert.deepEqual(separate([104, 100], 20), [112, 92]);
  assert.deepEqual(separate([100, 100], 20), [90, 110]);
  assert.deepEqual(separate([4, 2], 20), [32, 12], 'not above the upper edge');
  assert.deepEqual(separate([7], 20), [7]);
});

const epochs = (count) => Array.from({ length: count }, (_, index) => index + 1);

/** A cell is 20 pixels, the chart has 8 lines: the zero of the axis is at 170, the top at 10. */
function openChart({ width = 500, ...options } = {}) {
  const host = new FakeNode('div');
  host.clientWidth = width;
  const hovered = [];
  const chart = new EpochChart(host, {
    lines: 8, top: 1, format: (value) => `${value * 100}%`, describe: (index) => `epoch ${index + 1}`, onHover: (index) => hovered.push(index), ...options,
  });
  return { host, chart, hovered, curves: () => chart.svg.all('path').filter(({ attributes }) => attributes.class.startsWith('curve')), words: (name) => chart.svg.all('text').filter(({ attributes }) => attributes.class === name) };
}

test('a chart puts every epoch in its cell', () => {
  const { chart, curves, words } = openChart();
  chart.update({ epochs: epochs(12), label: 'Correct answers', series: [
    { name: 'training', values: [0, 0.25, 0.5, 1, 1, 1, 1, 1, 1, 1, 1, 0.5] },
    { name: 'held-out', values: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.45], dashed: true },
  ] });
  assert.equal(chart.svg.attributes['aria-label'], 'Correct answers');
  assert.equal(chart.svg.attributes.viewBox, '0 0 500 200');
  const [known, held] = curves();
  assert.equal(known.attributes.d.split('L').slice(0, 4).join(' '), 'M60.0 170.0 80.0 130.0 100.0 90.0 120.0 10.0');
  assert.equal(known.attributes.d.split('L').at(-1), '280.0 90.0');
  assert.equal(known.attributes.class, 'curve');
  assert.equal(held.attributes.class, 'curve dashed');
  assert.deepEqual(chart.svg.all('circle').map(({ attributes }) => [attributes.cx, attributes.cy]), [['280', '90'], ['280', '98']]);

  const names = words('name');
  assert.deepEqual(names.map((node) => node.textContent), ['training', 'held-out']);
  assert.deepEqual(names.map(({ attributes }) => attributes.y), ['84', '104'], 'the names are moved apart');
  const ticks = words('tick').map((node) => [node.textContent, node.attributes.x, node.attributes.y]);
  assert.deepEqual(ticks.slice(0, 5), [['0%', '50', '170'], ['25%', '50', '130'], ['50%', '50', '90'], ['75%', '50', '50'], ['100%', '50', '10']]);
  assert.deepEqual(ticks.slice(5), [['1', '60', '192'], ['5', '140', '192'], ['10', '240', '192']]);
});

test('a long training is squeezed into the width of the page', () => {
  const { chart, curves } = openChart();
  chart.update({ epochs: epochs(101), label: '', series: [{ values: epochs(101).map(() => 0) }] });
  const places = curves()[0].attributes.d.slice(1).split('L').map((point) => Number(point.split(' ')[0]));
  assert.equal(places.length, 101);
  assert.equal(places[0], 60);
  assert.equal(places.at(-1), 480, 'one cell remains at the right edge');
});

test('the loss chooses the axis by itself; an empty or hidden chart is not an error', () => {
  const { host, chart, curves, words } = openChart({ top: null, format: String });
  chart.point(0);
  chart.update({ epochs: [1, 2], label: '', series: [{ values: [2.3, 1] }] });
  assert.equal(curves()[0].attributes.d, 'M60.0 78.0L80.0 130.0', 'the top of the axis is 4');
  chart.update({ epochs: [], label: '', series: [{ values: [] }] });
  assert.equal(curves().length, 0);
  assert.deepEqual(words('tick').map((node) => node.textContent), ['0', '0.25', '0.5', '0.75', '1']);

  host.clientWidth = 0;
  chart.update({ epochs: [1], label: '', series: [{ values: [1] }] });
  assert.equal(curves().length, 0);
  host.clientWidth = 500;
  page.notify('ResizeObserver', host);
  assert.equal(curves().length, 1, 'painted as soon as there is room');
});

test('the numbers on the axis have as many digits as its step needs', () => {
  for (const [step, digits] of [[5, 0], [1, 0], [0.5, 1], [0.25, 2], [0.1, 1], [0.05, 2], [0.0005, 4], [0.00000025, 8], [1.5, 1]]) {
    assert.equal(digitsOf(step), digits, String(step));
  }
  const { chart, words } = openChart({ top: null, format: (value, digits) => value.toFixed(digits) });
  const labels = (values) => {
    chart.update({ epochs: epochs(values.length), label: '', series: [{ values }] });
    return words('tick').slice(0, 5).map((node) => node.textContent);
  };
  assert.deepEqual(labels([0.004, 0.0021]), ['0.000', '0.001', '0.002', '0.003', '0.004'], 'a small loss has different numbers on every line');
  assert.deepEqual(labels([2.3, 1]), ['0', '1', '2', '3', '4']);
});

test('the pointer finds the nearest epoch and the chart shows it', () => {
  const { host, chart, hovered } = openChart();
  const move = (clientX) => chart.svg.dispatchEvent(event('pointermove', { clientX }));
  move(100);
  assert.deepEqual(hovered, [], 'nothing to point at yet');
  chart.update({ epochs: epochs(4), label: '', series: [{ values: [0, 0, 0, 0] }] });
  chart.svg.bounds.left = 1000;
  for (const x of [1060, 1089, 1091, 1000, 1400]) move(x);
  chart.svg.dispatchEvent(event('pointerleave'));
  assert.deepEqual(hovered, [0, 1, 2, 0, 3, null]);

  chart.tip.offsetWidth = 100;
  const cursor = () => chart.svg.all('path').find(({ attributes }) => attributes.class === 'cursor').attributes;
  assert.equal(chart.tip.hidden, true);
  chart.point(2);
  assert.equal(chart.tip.hidden, false);
  assert.equal(chart.tip.textContent, 'epoch 3');
  assert.equal(chart.tip.style.left, '112px');
  assert.deepEqual([cursor().visibility, cursor().d], ['visible', 'M100 10V170']);
  host.clientWidth = 180;
  chart.point(2);
  assert.equal(chart.tip.style.left, '80px', 'the words stay inside');
  chart.point(4);
  assert.deepEqual([cursor().visibility, chart.tip.hidden], ['hidden', true], 'no such epoch');
  chart.point(0);
  chart.point(null);
  assert.deepEqual([cursor().visibility, chart.tip.hidden], ['hidden', true]);
});

/* The sum in a column */

const text = { t: (key) => `<${key}>` };
function openTable(columns) {
  const host = new FakeNode('div');
  const table = new SumTable(host, { text, columns });
  return { table, host, look: () => table.body.rows.map((row) => [row.attributes.class, ...row.children.map((cell) => cell.textContent)]) };
}

test('a sum is written with signs, and each row says what it is', () => {
  const { table, host, look } = openTable(['sum.from', 'sum.signal', 'sum.weight', 'sum.addend']);
  assert.deepEqual(host.querySelector('thead').all('th').map((cell) => cell.textContent), ['<sum.from>', '<sum.signal>', '<sum.weight>', '<sum.addend>']);
  table.show([
    { name: 'pixel', signal: 0.5, weight: -0.25, value: -0.125, kind: 'addend' },
    { name: 'silent', signal: 0, weight: 2, value: 0, kind: 'addend' },
    { name: 'others', value: 1.5 },
    { name: 'z', value: 1.375, kind: 'total' },
    { name: 'a', value: 0.79818, kind: 'result', plain: true },
  ]);
  assert.deepEqual(look(), [
    ['addend subtracts', 'pixel', '0.5000', '−0.2500', '−0.1250'],
    ['addend', 'silent', '0.0000', '+2.0000', '0.0000'],
    ['part adds', 'others', '+1.5000'],
    ['total adds', 'z', '+1.3750'],
    ['result', 'a', '0.7982'],
  ]);
  assert.deepEqual(table.body.rows.map((row) => row.children[0].attributes.colspan), [undefined, undefined, '3', '3', '3']);
});

test('a narrow sum has no head and no empty columns', () => {
  const { table, host } = openTable();
  assert.equal(host.querySelector('thead'), null);
  table.show([{ name: 'bias', value: 1 }]);
  assert.equal(table.body.rows[0].children[0].attributes.colspan, undefined);
});

test('a row that can be chosen is a button and keeps the focus when the numbers change', () => {
  const { table, look } = openTable();
  const picked = [];
  const rows = (chosen) => [0, 1, 2].map((index) => ({ name: `map ${index}`, value: index, picked: index === chosen, onPick: () => picked.push(index) }));
  table.show([...rows(1), { name: 'bias', value: 0.5 }]);
  const buttons = () => table.body.all('button');
  assert.deepEqual(buttons().map(({ attributes }) => attributes['aria-pressed']), ['false', 'true', 'false']);
  buttons()[2].dispatchEvent(event('click'));
  assert.deepEqual(picked, [2]);

  const old = buttons()[2];
  old.focus();
  table.show([...rows(2).map((row) => ({ ...row, name: `${row.name}!`, value: -row.value })), { name: 'bias', value: 0.75 }]);
  assert.equal(buttons()[2], old, 'the window walks many times a second: the same rows stay on the page');
  assert.deepEqual(look()[2], ['part subtracts', 'map 2!', '−2.0000']);
  assert.deepEqual(look()[3], ['part adds', 'bias', '+0.7500']);
  assert.deepEqual(buttons().map(({ attributes }) => attributes['aria-pressed']), ['false', 'false', 'true']);
  table.show(rows(2));
  assert.notEqual(buttons()[2], old, 'another sum has its own rows');
  assert.equal(page.document.activeElement, buttons()[2]);
  table.show(rows(2).slice(0, 1));
  const elsewhere = new FakeNode('input');
  elsewhere.focus();
  table.show(rows(0));
  assert.equal(page.document.activeElement, elsewhere, 'the focus is not taken from another place');
});

/* The digit of 5×7 cells */

test('the answer is written with the cells of the digit', () => {
  const svg = new FakeNode('svg');
  const write = createPixelDigit(svg);
  const cells = svg.all('rect');
  const picture = () => cells.map((cell, index) => (cell.classes.has('on') ? '#' : '.') + (index % 5 === 4 ? '\n' : '')).join('');
  assert.equal(svg.attributes.viewBox, '0 0 5 7');
  assert.equal(cells.length, 35);
  assert.deepEqual([cells[13].attributes.x, cells[13].attributes.y], ['3.03', '2.03']);

  write(7);
  assert.equal(picture(), '#####\n....#\n...#.\n..#..\n.#...\n.#...\n.#...\n');
  assert.equal(svg.style['--strength'], '1');
  write(1, 0);
  assert.equal(picture(), '..#..\n.##..\n..#..\n..#..\n..#..\n..#..\n.###.\n');
  assert.equal(svg.style['--strength'], '0.22');
  write(0, 0.5);
  near(Number(svg.style['--strength']), 0.61, 'strength');
  assert.equal(picture().split('\n')[0], '.###.', 'zero is a digit, not nothing');
  write(null);
  assert.equal(picture().includes('#'), false);
});

/* The canvas with a clock */

function openStage(t) {
  page.observers.length = 0;
  page.frames.length = 0;
  page.lessMotion.matches = false;
  page.document.hidden = false;
  page.colors = { '--paper': ' #fff ', '--ink': '#112' };
  t.after(() => { globalThis.devicePixelRatio = 1; });
  const canvas = new FakeNode('canvas');
  Object.assign(canvas, { clientWidth: 400, clientHeight: 200 });
  const seen = { plates: 0, moving: [], states: 0, layouts: 0 };
  const stage = new StageCanvas(canvas, {
    plate: () => { seen.plates += 1; }, moving: (_, isMoving) => seen.moving.push(isMoving),
    onState: () => { seen.states += 1; }, onLayout: () => { seen.layouts += 1; },
  });
  page.notify('ResizeObserver', canvas);
  return { canvas, stage, seen };
}

test('the picture is as sharp as the screen, but not sharper than 2.5 pixels', (t) => {
  const { canvas, stage } = openStage(t);
  assert.deepEqual([canvas.width, canvas.height, stage.width, stage.height, stage.unit], [400, 200, 400, 200, 20]);
  for (const [ratio, width] of [[1.5, 600], [2.5, 1000], [4, 1000]]) {
    globalThis.devicePixelRatio = ratio;
    page.notify('ResizeObserver', canvas);
    assert.deepEqual([canvas.width, stage.plate.width], [width, width], `ratio ${ratio}`);
  }
  canvas.clientWidth = 0;
  page.notify('ResizeObserver', canvas);
  assert.equal(stage.width, 400, 'a hidden canvas keeps its picture');
});

test('what stands around the picture is put in its place while the picture is still off the screen', async (t) => {
  t.after(() => { delete page.document.fonts; });
  let loaded;
  page.document.fonts = { ready: new Promise((done) => { loaded = done; }) };
  const { canvas, seen } = openStage(t);
  page.notify('IntersectionObserver', canvas, { isIntersecting: true }, { isIntersecting: false });
  page.frame(0);
  assert.deepEqual([seen.layouts, seen.plates], [1, 0], 'the last word of the observer counts: the picture is out of sight');
  canvas.clientWidth = 300;
  page.notify('ResizeObserver', canvas);
  assert.equal(seen.layouts, 2);
  // With their own letters the names have another width.
  loaded();
  await page.document.fonts.ready;
  assert.deepEqual([seen.layouts, seen.plates], [3, 0]);
  canvas.clientWidth = 0;
  page.notify('ResizeObserver', canvas);
  assert.equal(seen.layouts, 3, 'a hidden canvas has no layout');
});

test('the still part is painted only after a change, and a still picture asks for no frames', (t) => {
  const { stage, seen } = openStage(t);
  stage.redraw();
  stage.redraw();
  assert.equal(page.frame(0), 1, 'one frame for any number of changes');
  assert.deepEqual([seen.plates, seen.moving], [1, [false]]);
  assert.equal(page.frames.length, 0);

  stage.play();
  for (const time of [10, 20, 30]) assert.equal(page.frame(time), 1);
  assert.equal(seen.plates, 1);
  assert.deepEqual(seen.moving, [false, true, true, true]);

  page.colors['--ink'] = '#eee';
  stage.refreshTheme();
  assert.deepEqual([stage.colors.ink, stage.colors.paper], ['#eee', '#fff']);
  page.frame(40);
  assert.equal(seen.plates, 2);
  stage.rest();
  page.frame(50);
  assert.equal(page.frames.length, 0);
});

test('a picture nobody can see is painted when it comes into sight, and before printing', (t) => {
  const { canvas, stage, seen } = openStage(t);
  page.frame(0);
  page.notify('IntersectionObserver', canvas, { isIntersecting: false });
  page.frame(1);
  Object.assign(seen, { plates: 0, moving: [] });
  stage.redraw();
  page.frame(2);
  assert.deepEqual([seen.plates, seen.moving, page.frames.length], [0, [], 0], 'no work off the screen');
  page.notify('IntersectionObserver', canvas, { isIntersecting: true });
  page.frame(3);
  assert.deepEqual([seen.plates, seen.moving], [1, [false]]);

  page.notify('IntersectionObserver', canvas, { isIntersecting: false });
  page.colors['--ink'] = '#eee';
  stage.refreshTheme(true);
  assert.deepEqual([seen.plates, seen.moving.length, stage.colors.ink], [2, 2, '#eee'], 'the paper does not wait for a frame');
});

test('the clock counts only the time when the motion is seen', (t) => {
  const { canvas, stage, seen } = openStage(t);
  page.frame(0);
  let time = 1000;
  /** Two frames 40 ms apart: how far the clock went. */
  const run = () => {
    const before = stage.clock;
    page.frame(time += 5000);
    page.frame(time += 40);
    return stage.clock - before;
  };
  assert.equal(run(), 0, 'not started');
  stage.play();
  assert.equal(run(), 40, 'the first frame after a stop only marks the time');
  page.frame(time += 700);
  assert.equal(stage.clock, 140, 'a late frame counts as 100 ms');
  stage.speed = 0.5;
  page.frame(time += 40);
  assert.equal(stage.clock, 160);
  stage.speed = 1;

  const stops = [
    ['pause', () => stage.setPaused(true), () => stage.setPaused(false)],
    ['another tab', () => { page.document.hidden = true; page.document.dispatchEvent(event('visibilitychange')); },
      () => { page.document.hidden = false; page.document.dispatchEvent(event('visibilitychange')); }],
    ['off the screen', () => page.notify('IntersectionObserver', canvas, { isIntersecting: false }),
      () => page.notify('IntersectionObserver', canvas, { isIntersecting: true })],
    ['less motion', () => { page.lessMotion.matches = true; page.lessMotion.dispatchEvent(event('change')); },
      () => { page.lessMotion.matches = false; page.lessMotion.dispatchEvent(event('change')); }],
    ['rest', () => stage.rest(), () => stage.play()],
  ];
  for (const [name, stop, start] of stops) {
    stop();
    assert.equal(stage.isMoving, false, name);
    assert.equal(run(), 0, name);
    assert.equal(page.frames.length, 0, `${name}: no frames are asked for`);
    start();
    assert.equal(stage.isMoving, true, `${name} is over`);
    assert.equal(run(), 40, `${name} is over`);
  }
  assert.equal(stage.canMove, true);
  assert.equal(seen.states, 7, 'play, pause twice, less motion twice, rest and play');
});

test('the pointer is found on a zoomed page, and small letters stay readable', (t) => {
  const { canvas, stage } = openStage(t);
  canvas.bounds = { left: 100, top: 50, width: 800, height: 400 };
  assert.deepEqual(stage.point({ clientX: 300, clientY: 150 }), { x: 100, y: 50 });
  assert.match(stage.font(1), /^400 20px "Golos Text"/);
  assert.match(stage.font(0.5, { mono: true, weight: 700 }), /^700 12px "JetBrains Mono"/);
});

test('the colours come from the style sheet', () => {
  page.colors = { '--paper': '1', '--line': '2', '--ink': '3', '--ink-soft': ' 4', '--plus': '5', '--minus': '6' };
  assert.deepEqual(readColors(), { paper: '1', line: '2', ink: '3', 'ink-soft': '4', plus: '5', minus: '6' });
});

test('a map shows the sign with a colour and the size with density', () => {
  const colors = { ink: 'ink', plus: 'plus', minus: 'minus' };
  const paint = (options) => {
    const context = new FakeContext();
    paintMap(context, [4, 0, -2, 8], { x: 10, y: 20, columns: 2, cellWidth: 5, scale: 4, colors, ...options });
    assert.equal(context.globalAlpha, 1, 'the next drawing is not transparent');
    return context.calls;
  };
  const half = 0.5 ** 0.7;
  assert.deepEqual(paint(), [['fillRect', 'plus', 1, 10, 20, 5, 5], ['fillRect', 'minus', half, 10, 25, 5, 5], ['fillRect', 'plus', 1, 15, 25, 5, 5]]);
  assert.deepEqual(paint({ ink: true, cellHeight: 3 })[1], ['fillRect', 'ink', half, 10, 23, 5, 3]);
  assert.equal(paint({ scale: 0 }).length, 3, 'without a scale the cells are still painted');
});

test('a large map can be read without colours: what subtracts is crossed out', () => {
  const context = new FakeContext();
  paintMap(context, [4, 0, -2, -4], { x: 10, y: 20, columns: 2, cellWidth: 5, scale: 4, colors: { ink: 'ink', plus: 'plus', minus: 'minus', paper: 'paper' }, strokes: true });
  assert.deepEqual(context.calls.filter(([name]) => name === 'stroke'), [['stroke', 'paper', 1, 10, 30, 15, 25], ['stroke', 'paper', 1, 15, 30, 20, 25]]);
  assert.equal(context.globalAlpha, 1);
});

test('a line shows its term: solid adds, dashed subtracts, and the smallest one is still easy to see', () => {
  const look = (addend, share) => {
    const context = new FakeContext();
    styleLine(context, { addend, share, unit: 20, colors: { plus: 'plus', minus: 'minus' } });
    return [context.strokeStyle, context.dash.length > 0, context.globalAlpha, context.lineWidth];
  };
  assert.deepEqual(look(3, 1).slice(0, 2), ['plus', false]);
  assert.deepEqual(look(-3, 1).slice(0, 2), ['minus', true]);
  const [thin, thick] = [look(1, 0), look(1, 1)];
  assert.ok(thin[2] >= 0.7 && thick[2] <= 1 && thin[2] < thick[2], 'pale lines would be lost on the squares');
  assert.ok(thin[3] >= 0.9 && thick[3] >= 2.5 * thin[3], 'the width tells the size');
});

test('an answer in the picture has its digit, its bar and its percentage at the edge', () => {
  const context = new FakeContext();
  const stage = { colors: { ink: 'ink', 'ink-soft': 'soft' }, unit: 10, font: () => 'font' };
  paintAnswerRow(stage, context, { digit: 7, share: 0.5, words: '50%', x: 100, y: 40, w: 54 });
  assert.deepEqual(context.calls, [['fillText', '7', 'left', 103, 40], ['fillRect', 'ink', undefined, 112, 38, 10, 4], ['fillText', '50%', 'right', 151, 40]]);
});

test('a small share under a digit is seen as a part of the whole', () => {
  const context = new FakeContext();
  paintShare(context, { share: 0.1, x: 5, y: 7, w: 40, h: 2, colors: { ink: 'ink', line: 'line' } });
  assert.deepEqual(context.calls, [['fillRect', 'line', undefined, 5, 7, 40, 2], ['fillRect', 'ink', undefined, 5, 7, 4, 2]]);
});

test('the largest size in a list ignores the sign', () => {
  assert.equal(largest([1, -7, 3]), 7);
  assert.equal(largest(new Float32Array([0.5, 0.25])), 0.5);
  assert.equal(largest([]), 0);
});
