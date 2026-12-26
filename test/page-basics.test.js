import './support/shared-imports.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { createTranslator } = await import('../public/js/i18n.js');
const { LabError } = await import('../public/js/lab-error.js');
const { bindTheme, nextTurn, themeByClock, themeNow } = await import('../public/js/theme.js');
const { openStorage, readItem, writeItem } = await import('../public/js/storage.js');
const { fixed, precise, signed } = await import('../public/js/format.js');

const english = {
  greeting: 'Digit {digit}, step {step}, again {digit}',
  steps: { one: '{n} step', other: '{n} steps' },
  'error.file-too-large': 'The file is larger than {limit} MB',
  'error.unexpected': 'Something went wrong',
};
const russian = {
  steps: { one: '{n} шаг', few: '{n} шага', many: '{n} шагов', other: '{n} шага' },
  onlyOther: { other: 'шагов: {n}' },
};

function captureErrors(t) {
  const errors = [];
  t.mock.method(console, 'error', (...values) => { errors.push(values); });
  return errors;
}

test('a text gets its values; a missing value stays visible', () => {
  const { lang, t: text } = createTranslator('en', english);
  assert.equal(lang, 'en');
  assert.equal(text('greeting', { digit: 5, step: 0 }), 'Digit 5, step 0, again 5');
  assert.equal(text('greeting', { digit: 5 }), 'Digit 5, step {step}, again 5');
  assert.equal(text('greeting'), 'Digit {digit}, step {step}, again {digit}');
  assert.equal(text('greeting', { digit: '{step}', step: '$&' }), 'Digit {step}, step $&, again {step}');
});

test('a missing text shows its key and is reported in the console', (t) => {
  const errors = captureErrors(t);
  assert.equal(createTranslator('ru', russian).t('no.such.text'), 'no.such.text');
  assert.deepEqual(errors, [['No text for "no.such.text" (ru)']]);
});

test('plural forms follow the language', () => {
  const en = createTranslator('en', english).t;
  const ru = createTranslator('ru', russian).t;
  const forms = [
    [0, '0 steps', '0 шагов'],
    [1, '1 step', '1 шаг'],
    [2, '2 steps', '2 шага'],
    [5, '5 steps', '5 шагов'],
    [11, '11 steps', '11 шагов'],
    [21, '21 steps', '21 шаг'],
  ];
  for (const [n, inEnglish, inRussian] of forms) {
    assert.equal(en('steps', { n }), inEnglish);
    assert.equal(ru('steps', { n }), inRussian);
  }
  assert.equal(ru('onlyOther', { n: 5 }), 'шагов: 5', 'a form that is not given falls back to "other"');
});

test('percent follows the language', () => {
  const en = createTranslator('en', {}).percent;
  const ru = createTranslator('ru', {}).percent;
  assert.equal(en(0.173), '17.3%');
  assert.equal(ru(0.173), '17,3\u00a0%');
  assert.equal(en(0.173, 0), '17%');
  assert.equal(ru(0.173, 0), '17\u00a0%');
  assert.equal(en(1), '100.0%');
  assert.equal(en(0), '0.0%');
});

test('a known error speaks the language of the page and leaves the console quiet', (t) => {
  const errors = captureErrors(t);
  const { errorText } = createTranslator('en', english);
  assert.equal(errorText(new LabError('file-too-large', { limit: 5 })), 'The file is larger than 5 MB');
  assert.deepEqual(errors, []);
});

test('an unknown error gets the general text and goes to the console', (t) => {
  const errors = captureErrors(t);
  const { errorText } = createTranslator('en', english);
  const unknown = [new LabError('no-such-code'), new Error('boom'), Object.assign(new Error('foreign'), { code: 'file-too-large' })];
  for (const error of unknown) assert.equal(errorText(error), 'Something went wrong', error.message);
  assert.deepEqual(errors.map(([error]) => error), unknown);
});

const at = (hours, minutes = 0, day = 26) => new Date(2026, 11, day, hours, minutes);

test('the clock gives the dark theme from 20:00 to 07:00', () => {
  for (const [hours, minutes, theme] of [[0, 0, 'dark'], [6, 59, 'dark'], [7, 0, 'light'], [19, 59, 'light'], [20, 0, 'dark'], [23, 59, 'dark']]) {
    assert.equal(themeByClock(at(hours, minutes)), theme, `${hours}:${minutes}`);
  }
});

test('the next turn is the nearest 07:00 or 20:00', () => {
  for (const [now, turn] of [
    [at(0), at(7)],
    [at(6, 59), at(7)],
    [at(7), at(20)],
    [at(13, 45), at(20)],
    [at(19, 59), at(20)],
    [at(20), at(7, 0, 27)],
    [at(23, 59), at(7, 0, 27)],
    [new Date(2026, 11, 31, 22, 15, 30, 500), new Date(2027, 0, 1, 7)],
  ]) {
    const before = now.getTime();
    assert.equal(nextTurn(now).getTime(), turn.getTime(), String(now));
    assert.equal(now.getTime(), before, 'the given date is not changed');
  }
});

test('the own choice holds until its time, then the clock decides', () => {
  const noon = at(12);
  const saved = (theme, until) => JSON.stringify({ theme, until });
  assert.equal(themeNow(noon, saved('dark', noon.getTime() + 1)), 'dark');
  assert.equal(themeNow(at(22), saved('light', at(23).getTime())), 'light');
  assert.equal(themeNow(noon, saved('dark', noon.getTime())), 'light', 'expired this very moment');
  assert.equal(themeNow(noon, saved('dark', noon.getTime() - 1)), 'light');
});

test('a foreign record does not break the theme', () => {
  const later = at(23).getTime();
  for (const saved of [null, undefined, '', 'dark', '{', 'null', '[]', '5', '"dark"', '{"theme":"dark"}', JSON.stringify({ theme: 'blue', until: later }), JSON.stringify({ until: later })]) {
    assert.equal(themeNow(at(12), saved), 'light', String(saved));
    assert.equal(themeNow(at(22), saved), 'dark', String(saved));
  }
});

/** A storage that keeps strings, as the browser one does. */
function memoryStorage(entries = {}) {
  const items = new Map(Object.entries(entries));
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => { items.set(key, String(value)); },
    removeItem: (key) => { items.delete(key); },
  };
}

function replaceGlobal(t, name, descriptor) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, ...descriptor });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}

/** A page with a theme button at the given time; `load` binds the button, as a new load of the page does. */
function openPage(t, now, storage) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const page = Object.assign(new EventTarget(), { documentElement: { dataset: {} }, hidden: false });
  const browserWindow = new EventTarget();
  const systemColors = new EventTarget();
  replaceGlobal(t, 'document', { value: page });
  replaceGlobal(t, 'matchMedia', { value: (query) => {
    assert.equal(query, '(forced-colors: active)');
    return systemColors;
  } });
  replaceGlobal(t, 'localStorage', { value: storage });
  replaceGlobal(t, 'addEventListener', { value: browserWindow.addEventListener.bind(browserWindow) });
  const attributes = new Map();
  const button = Object.assign(new EventTarget(), {
    setAttribute: (name, value) => { attributes.set(name, value); },
    getAttribute: (name) => attributes.get(name) ?? null,
  });
  const changes = [];
  const load = () => bindTheme(button, { labels: { light: 'Light theme', dark: 'Dark theme' }, onChange: (value) => changes.push(value) });
  return { page, browserWindow, systemColors, button, changes, load, theme: () => page.documentElement.dataset.theme };
}

test('the page theme follows the button, the clock, the other tabs and waking up', (t) => {
  const storage = memoryStorage();
  const { page, browserWindow, button, changes, load, theme } = openPage(t, at(12), storage);
  const otherTab = (key, newValue) => browserWindow.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));

  load();
  assert.equal(theme(), 'light');
  assert.equal(button.getAttribute('aria-label'), 'Dark theme', 'the button names what it will do');
  assert.equal(button.title, 'Dark theme');

  button.dispatchEvent(new Event('click'));
  assert.equal(theme(), 'dark');
  assert.equal(button.getAttribute('aria-label'), 'Light theme');
  assert.deepEqual(JSON.parse(storage.getItem('digit-lab-theme')), { theme: 'dark', until: at(20).getTime() });

  button.dispatchEvent(new Event('click'));
  assert.equal(theme(), 'light');
  t.mock.timers.tick(8 * 3_600_000 - 1);
  assert.equal(theme(), 'light');
  t.mock.timers.tick(1);
  assert.equal(theme(), 'dark', 'at 20:00 the choice ends without a reload');

  const choice = JSON.stringify({ theme: 'light', until: at(7, 0, 27).getTime() });
  otherTab('another-key', choice);
  assert.equal(theme(), 'dark');
  otherTab('digit-lab-theme', choice);
  assert.equal(theme(), 'light');
  otherTab('digit-lab-theme', null);
  assert.equal(theme(), 'dark');
  page.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(changes.map(({ theme: now, atOnce }) => [now, atOnce]), ['light', 'dark', 'light', 'dark', 'light', 'dark'].map((now) => [now, false]), 'the same theme again is not a change');

  // The timer did not fire while the computer slept: only the clock moved.
  t.mock.timers.setTime(at(9, 0, 27).getTime());
  page.hidden = true;
  page.documentElement.dataset.theme = 'dark';
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(theme(), 'dark');
  page.hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(theme(), 'light');
});

test('paper is always light, and the pictures are painted before the page is printed', (t) => {
  const storage = memoryStorage();
  const { browserWindow, changes, load, theme } = openPage(t, at(22), storage);
  load();
  assert.equal(theme(), 'dark');
  changes.length = 0;
  browserWindow.dispatchEvent(new Event('beforeprint'));
  assert.equal(theme(), 'light');
  assert.deepEqual(changes, [{ theme: 'light', atOnce: true }]);
  browserWindow.dispatchEvent(new Event('afterprint'));
  assert.equal(theme(), 'dark', 'the night is back');
  assert.deepEqual(changes[1], { theme: 'dark', atOnce: false });
  assert.equal(storage.getItem('digit-lab-theme'), null, 'printing is not a choice of the reader');
});

test('by day the pictures are painted before printing too', (t) => {
  const { browserWindow, changes, load } = openPage(t, at(12), memoryStorage());
  load();
  changes.length = 0;
  browserWindow.dispatchEvent(new Event('beforeprint'));
  assert.deepEqual(changes, [{ theme: 'light', atOnce: true }]);
});

test('the pictures are painted anew when the system changes its colours', (t) => {
  const { systemColors, changes, load } = openPage(t, at(12), memoryStorage());
  load();
  changes.length = 0;
  systemColors.dispatchEvent(new Event('change'));
  assert.deepEqual(changes, [{ theme: 'light', atOnce: false }]);
});

test('the choice of the reader is still there after a reload', (t) => {
  const storage = memoryStorage({ 'digit-lab-theme': JSON.stringify({ theme: 'dark', until: at(20).getTime() }) });
  const { load, theme } = openPage(t, at(12), storage);
  load();
  assert.equal(theme(), 'dark');
});

test('the theme button works without a storage', (t) => {
  const { button, load, theme } = openPage(t, at(12), null);
  load();
  button.dispatchEvent(new Event('click'));
  assert.equal(theme(), 'dark');
  button.dispatchEvent(new Event('click'));
  assert.equal(theme(), 'light');
});

test('a browser without storage, or one that refuses it, gives null', (t) => {
  const storage = memoryStorage();
  replaceGlobal(t, 'testStorage', { get: () => storage });
  assert.equal(openStorage('testStorage'), storage);
  assert.equal(openStorage('noSuchStorage'), null);
  replaceGlobal(t, 'refusedStorage', { get: () => { throw new Error('SecurityError'); } });
  assert.equal(openStorage('refusedStorage'), null);
});

const refuse = () => { throw new Error('refused'); };

test('reading gives the value or null', () => {
  assert.equal(readItem(memoryStorage({ key: 'value' }), 'key'), 'value');
  assert.equal(readItem(memoryStorage({ key: '' }), 'key'), '');
  assert.equal(readItem(memoryStorage(), 'key'), null);
  assert.equal(readItem(null, 'key'), null);
  assert.equal(readItem({ getItem: refuse }, 'key'), null);
});

test('writing is true only when the value is really there', () => {
  const storage = memoryStorage({ key: 'old', other: 'kept' });
  assert.equal(writeItem(storage, 'key', 'new'), true);
  assert.equal(storage.getItem('key'), 'new');
  assert.equal(writeItem(storage, 'key', null), true);
  assert.equal(storage.getItem('key'), null);
  assert.equal(storage.getItem('other'), 'kept');

  const readOnly = { ...memoryStorage({ key: 'old' }), setItem: () => {}, removeItem: () => {} };
  assert.equal(writeItem(readOnly, 'key', 'new'), false);
  assert.equal(writeItem(readOnly, 'key', null), false);
  assert.equal(writeItem({ ...memoryStorage(), setItem: refuse }, 'key', 'new'), false);
  assert.equal(writeItem({ ...memoryStorage(), removeItem: refuse }, 'key', null), false);
  assert.equal(writeItem(null, 'key', 'new'), false);
  assert.equal(writeItem(null, 'key', null), false);
});

const check = (format, cases) => {
  for (const [args, text] of cases) assert.equal(format(...args), text, `${format.name}(${args.map((value) => (Object.is(value, -0) ? '-0' : value)).join(', ')})`);
};

test('fixed: fixed digits, a true minus sign, no negative zero', () => {
  check(fixed, [
    [[1.234], '1.23'], [[-1.234], '\u22121.23'], [[1.234, 1], '1.2'], [[-7, 0], '\u22127'],
    [[0], '0.00'], [[-0], '0.00'], [[-0.001], '0.00'], [[-0.006], '\u22120.01'], [[-0.001, 3], '\u22120.001'],
    [[NaN], '\u2013'], [[Infinity], '\u2013'], [[-Infinity], '\u2013'], [[undefined], '\u2013'],
  ]);
});

test('signed: a plus for positive numbers, no sign for zero', () => {
  check(signed, [
    [[1.234], '+1.23'], [[-1.234], '\u22121.23'], [[0.5, 1], '+0.5'],
    [[0], '0.00'], [[-0], '0.00'], [[0.001], '0.00'], [[-0.001], '0.00'],
    [[NaN], '\u2013'], [[Infinity], '\u2013'], [[-Infinity], '\u2013'],
  ]);
});

test('precise: tiny numbers keep their size', () => {
  check(precise, [
    [[0.5], '0.500000'], [[-0.25], '\u22120.250000'], [[0.5, 3], '0.500'],
    [[0], '0.000000'], [[-0], '0.000000'],
    [[0.000006], '0.000006'], [[0.000004], '4.000e\u22126'], [[-0.000004], '\u22124.000e\u22126'], [[1.5e-12], '1.500e\u221212'],
    [[0.004, 3], '4.000e\u22123'], [[0.006, 3], '0.006'],
    [[NaN], '\u2013'], [[Infinity], '\u2013'], [[-Infinity], '\u2013'],
  ]);
});
