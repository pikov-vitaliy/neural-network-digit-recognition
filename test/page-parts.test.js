import './support/shared-imports.js';
import { FakeNode, page } from './support/fake-page.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { Announcer, Notice } = await import('../public/js/messages.js');
const { enable, press, pressOnce, reveal, show } = await import('../public/js/dom.js');
const { TeachPanel } = await import('../public/js/teach-panel.js');
const { lossFormula } = await import('../public/js/teacher-view.js');

const event = (type, fields = {}) => Object.assign(new Event(type, { cancelable: true }), fields);

/* The line about a trouble */

function openNotice(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const host = new FakeNode('div');
  const words = new FakeNode('p');
  const close = new FakeNode('button');
  host.append(words, close);
  host.hidden = true;
  let watched = false;
  host.matches = (selector) => {
    assert.equal(selector, ':hover, :focus-within');
    return watched;
  };
  page.named = { notice: host, 'notice-text': words, 'notice-close': close };
  page.document.activeElement = null;
  return { notice: new Notice(), host, words, close, watch: (value) => { watched = value; } };
}

test('the line about a trouble leaves after a while, but not while somebody reads it', (t) => {
  const { notice, host, words, watch } = openNotice(t);
  notice.show('The file is empty');
  assert.deepEqual([host.hidden, words.textContent], [false, 'The file is empty']);
  t.mock.timers.tick(8000);
  notice.show('The file is too large');
  t.mock.timers.tick(8000);
  assert.equal(host.hidden, false, 'a new trouble has its own time');
  watch(true);
  t.mock.timers.tick(60_000);
  assert.equal(host.hidden, false, 'the pointer or the focus is on it');
  watch(false);
  t.mock.timers.tick(9000);
  assert.equal(host.hidden, true);
});

test('Escape and the button close the line and give the focus back', (t) => {
  const { notice, host, close } = openNotice(t);
  const place = new FakeNode('button');
  notice.show('A trouble');
  host.dispatchEvent(event('focusin', { relatedTarget: place }));
  close.focus();
  close.dispatchEvent(event('click'));
  assert.equal(host.hidden, true);
  assert.equal(page.document.activeElement, place);

  const elsewhere = new FakeNode('input');
  elsewhere.focus();
  notice.show('Another trouble');
  page.document.dispatchEvent(event('keydown', { key: 'a' }));
  assert.equal(host.hidden, false);
  page.document.dispatchEvent(event('keydown', { key: 'Escape' }));
  assert.equal(host.hidden, true);
  assert.equal(page.document.activeElement, elsewhere, 'the focus is not taken from another place');
});

/* The line for a screen reader */

test('a screen reader hears what has happened together with the answer, and only once', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const host = new FakeNode('p');
  page.named = { announcer: host };
  const announcer = new Announcer();
  const said = () => {
    t.mock.timers.tick(700);
    const words = host.textContent;
    host.textContent = '';
    return words;
  };

  announcer.update('It is 3');
  t.mock.timers.tick(400);
  announcer.update('It is 8');
  t.mock.timers.tick(400);
  assert.equal(host.textContent, '', 'not while the pen moves');
  assert.equal(said(), 'It is 8');
  announcer.update('It is 8');
  assert.equal(said(), '', 'the same answer is not said again');

  announcer.tell('One step is done.');
  announcer.update('It is 8');
  announcer.update('It is 8');
  assert.equal(said(), 'One step is done. It is 8', 'the event is said with the answer even when the answer is the same');
  announcer.update('It is 8');
  assert.equal(said(), '');
  announcer.update('Draw a digit');
  assert.equal(said(), 'Draw a digit');
});

/* Buttons */

test('a button that goes off gives its focus to a neighbour', () => {
  for (const [change, off] of [[enable, (button) => button.disabled], [show, (button) => button.hidden]]) {
    const button = new FakeNode('button');
    const neighbour = new FakeNode('canvas');
    button.focus();
    change(button, true, neighbour);
    assert.deepEqual([off(button), page.document.activeElement], [false, button]);
    change(button, false, neighbour);
    assert.deepEqual([off(button), page.document.activeElement], [true, neighbour]);
    const elsewhere = new FakeNode('input');
    elsewhere.focus();
    change(button, false, neighbour);
    assert.equal(page.document.activeElement, elsewhere, 'a button without the focus gives nothing');
  }
});

test('a pressed button is written only when it changes', () => {
  const button = new FakeNode('button');
  let writes = 0;
  const { setAttribute } = button;
  button.setAttribute = (...values) => {
    writes += 1;
    setAttribute.apply(button, values);
  };
  for (const on of [true, true, false, false, false]) press(button, on);
  assert.deepEqual([button.getAttribute('aria-pressed'), writes], ['false', 2]);
});

test('holding Enter down is one press; other keys are left alone', () => {
  const button = new FakeNode('button');
  pressOnce(button);
  const stopped = (fields) => {
    const press1 = event('keydown', fields);
    button.dispatchEvent(press1);
    return press1.defaultPrevented;
  };
  assert.equal(stopped({ key: 'Enter', repeat: false }), false);
  assert.equal(stopped({ key: 'Enter', repeat: true }), true);
  assert.equal(stopped({ key: 'Tab', repeat: true }), false, 'the reader can still leave the button');
});

test('a part of the page is brought before the eyes, without motion for those who asked for none', (t) => {
  t.after(() => { page.lessMotion.matches = false; });
  const node = new FakeNode('section');
  const asked = [];
  node.scrollIntoView = (options) => asked.push(options);
  page.document.activeElement = null;
  reveal(node, { focus: false });
  assert.equal(page.document.activeElement, null);
  page.lessMotion.matches = true;
  reveal(node, { block: 'start' });
  assert.equal(page.document.activeElement, node);
  assert.deepEqual(asked, [{ block: 'center', behavior: 'smooth' }, { block: 'start', behavior: 'auto' }]);
});

/* The step towards the right digit */

function openTeaching(t) {
  t.mock.timers.enable({ apis: ['Date'] });
  let clock = 1000;
  t.mock.method(performance, 'now', () => clock);
  page.named = Object.fromEntries(['teach-digits', 'teach-step', 'teach-walk', 'teach-weight', 'teach-lead', 'teach-note'].map((id) => [id, new FakeNode('button')]));
  const steps = [];
  const text = { t: (key, values = {}) => [key, ...Object.values(values)].join(' '), percent: (share, digits) => `${(share * 100).toFixed(digits)}%` };
  const panel = new TeachPanel({ text, onStep: (...asked) => { steps.push(asked); panel.rest(); }, onWalk: () => {}, onWeight: () => {} });
  const mlp = { kind: 'mlp', busy: false, mode: 'training' };
  const state = { session: mlp, sample: null, result: { prediction: 3 }, ready: true, sheetNumber: 1, inputVersion: 7, handled: false, lastStep: null };
  const { 'teach-step': step, 'teach-note': note, 'teach-lead': lead } = page.named;
  return {
    panel, state, steps, step, note, lead, mlp, wait: (milliseconds) => { clock += milliseconds; },
    show: (change = {}) => panel.update({ ...Object.assign(state, change) }),
    click: () => step.dispatchEvent(event('click')),
    choose: (digit) => panel.radios.find(({ attributes }) => attributes.value === String(digit)).dispatchEvent(event('change')),
  };
}

test('the page does not suggest what the network has answered: the reader names the digit', (t) => {
  const { panel, show, step, note, choose, click, steps } = openTeaching(t);
  show();
  assert.deepEqual([step.disabled, step.textContent, note.textContent], [true, 'teach.stepIdle', 'teach.choose']);
  assert.ok(panel.radios.every((radio) => !radio.checked && !radio.disabled));
  choose(8);
  assert.deepEqual([step.disabled, step.textContent, note.textContent], [false, 'teach.step 8', 'teach.before']);
  click();
  assert.deepEqual(steps, [[8, 7]], 'the digit of the reader and the sheet it was chosen for');
  show({ sheetNumber: 2, inputVersion: 9 });
  assert.deepEqual([step.disabled, step.textContent], [true, 'teach.stepIdle'], 'another picture forgets the choice');
});

test('an example brings its own label, and a held-out one is not taught at all', (t) => {
  const { panel, show, step, note, lead, click, steps } = openTeaching(t);
  show({ sample: { label: 5, split: 'train' } });
  assert.deepEqual([step.disabled, step.textContent, lead.textContent], [false, 'teach.step 5', 'teach.example 5']);
  assert.ok(panel.radios.every((radio) => radio.disabled), 'the label of an example is not a matter of choice');
  click();
  assert.deepEqual(steps, [[5, 7]]);
  show({ sample: { label: 5, split: 'validation' } });
  assert.deepEqual([step.disabled, note.textContent], [true, 'teach.heldOut']);
});

test('a double click is one step, but another picture or another network does not wait', (t) => {
  const { show, choose, click, steps, wait, mlp } = openTeaching(t);
  show();
  choose(8);
  click();
  show({ handled: true });
  wait(599);
  click();
  assert.equal(steps.length, 1, 'the second half of a double click');
  wait(1);
  click();
  assert.equal(steps.length, 2, 'a new press');

  show({ session: { ...mlp, kind: 'cnn' } });
  click();
  assert.equal(steps.length, 3, 'the other network');
  show({ sheetNumber: 2, sample: { label: 1, split: 'train' } });
  click();
  assert.equal(steps.length, 4, 'another picture');
  click();
  assert.equal(steps.length, 4);
});

test('the page says why there is nothing to teach', (t) => {
  const { show, step, note, choose } = openTeaching(t);
  show();
  choose(2);
  for (const [change, words] of [
    [{ result: null }, 'teach.nothing'], [{ ready: false }, 'error.noExamples'],
    [{ session: { kind: 'mlp', busy: false, mode: 'recognition' } }, 'teach.frozen'], [{ session: { kind: 'mlp', busy: true, mode: 'training' } }, 'teach.busy'],
  ]) {
    show(change);
    assert.deepEqual([step.disabled, note.textContent], [true, words]);
  }
  show({ result: { prediction: 2 }, ready: true, session: { kind: 'mlp', busy: false, mode: 'training' }, lastStep: { label: 2, before: 0.1, after: 0.25, loss: 2.302585 } });
  assert.equal(note.textContent, 'teach.done 2 10.00% 25.00% 2.3026');
});

/* The step taken apart */

test('the loss is shown as −ln(p) only while the logarithm of the shown p gives this loss', () => {
  assert.equal(lossFormula(0), 'L = −ln(p) = −ln(1.000000) = 0.000000');
  assert.equal(lossFormula(1.7), 'L = −ln(p) = −ln(0.1826835) = 1.700000');
  // The smallest number with all its digits is e^−708.396; from there on they go one by one, and at 745.2 it is 0.
  assert.equal(lossFormula(708), 'L = −ln(p) = −ln(3.307553e−308) = 708.000000');
  // What stands in the line is what a reader gets on a calculator.
  let lines = 0;
  for (let loss = 0; loss < 708; loss += 0.0917) {
    const [, shown, result] = /^L = −ln\(p\) = −ln\((.+)\) = (.+)$/.exec(lossFormula(loss).replaceAll('e−', 'e-'));
    assert.ok(Math.abs(-Math.log(Number(shown)) - Number(result)) <= 1.1e-6, `${shown}: ${-Math.log(Number(shown))}, not ${result}`);
    lines += 1;
  }
  assert.ok(lines > 7000);
  for (const loss of [709, 745, 746, 1e6]) assert.equal(lossFormula(loss), `L = ln(Σ exp(z)) − z = ${loss}.000000`);
});
