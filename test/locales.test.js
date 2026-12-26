import './support/shared-imports.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import enLive from '../public/js/locales/en.js';
import ruLive from '../public/js/locales/ru.js';
import enStill from '../src/pages/text.en.js';
import ruStill from '../src/pages/text.ru.js';
import enGuide from '../src/pages/guide.en.js';
import ruGuide from '../src/pages/guide.ru.js';

const program = new URL('../public/js/', import.meta.url);
const sources = readdirSync(program).filter((name) => name.endsWith('.js')).sort()
  .map((name) => ({ name, source: readFileSync(new URL(name, program), 'utf8') }));
const readPage = (name) => readFileSync(new URL(`../src/pages/${name}.html`, import.meta.url), 'utf8');
const template = readPage('index').replace('{{>head}}', readPage('head'));
/** What build-pages.js itself puts into the template. */
const ADDRESS = ['lang', 'otherLang', 'path', 'otherPath', 'pathEn', 'pathRu', 'guide'];

/** Texts whose names the program puts together. The values are listed by hand: a new name must be thought about. */
const STAGES = ['input', 'conv1', 'pool1', 'conv2', 'pool2', 'flat', 'output'];
const LESSON = ['input', 'sum', 'activation', 'loss', 'gradient', 'weight'];
const BUILT = {
  'second.${other.kind}Untrained': ['second.mlpUntrained', 'second.cnnUntrained'],
  'second.${other.kind}': ['second.mlp', 'second.cnn'],
  'cnn.field.${name}': ['map', 'y', 'x', 'channel', 'digit', 'source'].map((name) => `cnn.field.${name}`),
  'cnn.lead.${stage}': STAGES.map((stage) => `cnn.lead.${stage}`),
  'cnn.at.${stage}': STAGES.map((stage) => `cnn.at.${stage}`),
  "graph.column${index}${long ? '' : 'Short'}": [0, 1, 2, 3].flatMap((index) => [`graph.column${index}`, `graph.column${index}Short`]),
  'graph.column${layer}': ['graph.column1', 'graph.column2'],
  'map.${shape}.${this.values}': ['map.cells.addend', 'map.cells.weight', 'map.bars.addend', 'map.bars.weight'],
  'save.${trouble}': ['save.notSaved', 'save.notRemoved', 'save.conflict'],
  'leave.${name}': ['leave.mlp', 'leave.cnn'],
  'teacher.${name}': LESSON.map((name) => `teacher.${name}`),
  'teacher.${name}Text': LESSON.map((name) => `teacher.${name}Text`),
  'error.${error.code}': [],
};

const placesOf = (text) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name))].sort();
const formsOf = (entry) => (typeof entry === 'string' ? { text: entry } : entry);

/** The names of the texts inside a piece of the program, written whole or put together. */
function keysIn(code) {
  const whole = [...code.matchAll(/'([a-z]+\.[A-Za-z0-9]+)'/g)].map(([, key]) => key);
  const built = [...code.matchAll(/`([a-z]+\.[^`]*\$\{[^`]*)`/g)].flatMap(([, pattern]) => {
    assert.ok(Object.hasOwn(BUILT, pattern), `a new name put together from parts: ${pattern}. Add its values to BUILT`);
    return BUILT[pattern];
  });
  return [...whole, ...built];
}

/** Splits the code at the commas that are outside of brackets and strings, up to the bracket that closes it. */
function splitArguments(code) {
  const parts = [''];
  let depth = 0;
  let quote = null;
  for (const character of code) {
    if (quote) {
      if (character === quote) quote = null;
    } else if ('\'"`'.includes(character)) quote = character;
    else if ('([{'.includes(character)) depth += 1;
    else if (')]}'.includes(character)) {
      if (depth === 0) return parts.map((part) => part.trim()).filter(Boolean);
      depth -= 1;
    } else if (character === ',' && depth === 0) {
      parts.push('');
      continue;
    }
    parts[parts.length - 1] += character;
  }
  throw new Error(`No closing bracket: ${code.slice(0, 80)}`);
}

/** The names of the values in an object literal; `...where` is looked up in the same file. */
function namesIn(literal, source) {
  if (!literal) return [];
  assert.ok(literal.startsWith('{'), `the values are not written on the spot: ${literal}`);
  return splitArguments(literal.slice(1)).flatMap((part) => {
    if (!part.startsWith('...')) return [part.match(/^\w+/)[0]];
    const start = `const ${part.slice(3)} = `;
    assert.ok(source.includes(start), `where does ${part} come from?`);
    return namesIn(source.slice(source.indexOf(start) + start.length), source);
  });
}

/** Every call of t(...) and every new LabError(...): the texts it can show and the values it gives. */
const uses = sources.flatMap(({ name, source }) => [
  ...[...source.matchAll(/(?<![\w$])t\(/g)].map(({ index }) => {
    const [first = '', second] = splitArguments(source.slice(index + 2));
    return { name, keys: keysIn(first), names: () => namesIn(second, source) };
  }),
  ...[...source.matchAll(/new LabError\(/g)].map(({ index }) => {
    const [first, second] = splitArguments(source.slice(index + 'new LabError('.length));
    return { name, keys: [`error.${first.match(/^'(\w+)'$/)[1]}`], names: () => namesIn(second, source) };
  }),
]).filter(({ keys }) => keys.length);

const askedByProgram = new Set([...sources.flatMap(({ source }) => keysIn(source)), ...uses.flatMap(({ keys }) => keys)]);
const askedByTemplate = new Set([...template.matchAll(/\{\{"?([\w.]+)"?\}\}/g)].map(([, key]) => key).filter((key) => !ADDRESS.includes(key)));

test('both languages have the same texts with the same values', () => {
  for (const [name, en, ru, least] of [['program', enLive, ruLive, 100], ['page', enStill, ruStill, 100], ['guide', enGuide, ruGuide, 10]]) {
    assert.ok(Object.keys(en).length > least, `${name}: too few texts to believe the test`);
    assert.deepEqual(Object.keys(ru).sort(), Object.keys(en).sort(), name);
    for (const key of Object.keys(en)) {
      assert.equal(typeof ru[key], typeof en[key], key);
      const expected = placesOf(Object.values(formsOf(en[key]))[0]);
      for (const [lang, entry] of [['en', en[key]], ['ru', ru[key]]]) {
        for (const [form, text] of Object.entries(formsOf(entry))) assert.deepEqual(placesOf(text), expected, `${key}, ${lang}, ${form}`);
      }
    }
  }
});

test('every text is a clean line', () => {
  for (const [lang, dictionary] of Object.entries({ enLive, ruLive, enStill, ruStill, enGuide, ruGuide })) {
    for (const [key, entry] of Object.entries(dictionary)) {
      for (const text of Object.values(formsOf(entry))) {
        assert.equal(typeof text, 'string', `${lang}: ${key}`);
        assert.ok(text.length > 0 && text === text.trim(), `${lang}: ${key} is empty or has spaces at the ends`);
        assert.doesNotMatch(text.replace(/\{\w+\}/g, ''), /[{}]/, `${lang}: ${key} has a broken place for a value`);
      }
    }
  }
});

test('the forms of the plural are complete', () => {
  const plural = (dictionary) => Object.entries(dictionary).filter(([, entry]) => typeof entry !== 'string');
  assert.ok(plural(enLive).length >= 5);
  for (const [dictionary, forms] of [[enLive, ['one', 'other']], [ruLive, ['few', 'many', 'one', 'other']]]) {
    for (const [key, entry] of plural(dictionary)) {
      assert.deepEqual(Object.keys(entry).sort(), forms, key);
      assert.ok(placesOf(entry.other).includes('n'), `${key} has no place for the number`);
    }
  }
  assert.deepEqual([...plural(enStill), ...plural(ruStill)], [], 'a still page has no numbers to choose a form by');
});

test('the English texts have no Russian letters, the Russian ones are translated', () => {
  const texts = (...dictionaries) => dictionaries.flatMap((dictionary) => Object.entries(dictionary)).map(([key, entry]) => [key, Object.values(formsOf(entry)).join(' ')]);
  const cyrillic = /\p{Script=Cyrillic}/u;
  // The link to the other language is written in that language.
  for (const dictionary of [{ ...enLive, ...enStill }, enGuide]) assert.deepEqual(texts(dictionary).filter(([, text]) => cyrillic.test(text)), [['nav.otherLanguage', 'Русский']]);
  assert.deepEqual(texts(ruLive, ruStill).filter(([, text]) => !cyrillic.test(text)).map(([key]) => key).sort(), [
    'graph.half', 'nav.otherLanguage', 'nav.otherShort', 'page.image', 'page.locale', 'sum.addend', 'sum.relu', 'sum.sigmoid', 'table.addend', 'table.contribution',
  ], 'only formulas, names and codes are the same in both languages');
});

test('every text the program asks for is there', () => {
  assert.ok(askedByProgram.size > 100 && uses.length > 100, `found only ${askedByProgram.size} names in ${uses.length} calls`);
  assert.deepEqual([...askedByProgram].filter((key) => !Object.hasOwn(enLive, key)), []);
});

test('every text of the template is there, and nothing is written twice', () => {
  assert.ok(askedByTemplate.size > 100);
  assert.deepEqual([...askedByTemplate].filter((key) => !Object.hasOwn(enStill, key) && !Object.hasOwn(enLive, key)), []);
  assert.deepEqual(Object.keys(enStill).filter((key) => Object.hasOwn(enLive, key)), []);
  for (const key of askedByTemplate) if (Object.hasOwn(enLive, key)) assert.deepEqual(placesOf(String(enLive[key])), [], `${key} waits for values the page does not have`);
});

test('there are no texts nobody uses', () => {
  assert.deepEqual(Object.keys(enLive).filter((key) => !askedByProgram.has(key) && !askedByTemplate.has(key)), [], 'public/js/locales');
  assert.deepEqual(Object.keys(enStill).filter((key) => !askedByTemplate.has(key)), [], 'src/pages');
});

test('every call gives all the values its text waits for', () => {
  let checked = 0;
  const called = new Set();
  for (const { name, keys, names } of uses) {
    const given = names();
    for (const key of keys) {
      called.add(key);
      const missing = Object.values(formsOf(enLive[key] ?? '')).flatMap(placesOf).filter((place) => !given.includes(place));
      assert.deepEqual(missing, [], `${name} shows "${key}" without these values`);
      if (typeof enLive[key] === 'object') assert.ok(given.includes('n'), `${name}: "${key}" needs a number to choose its form`);
      checked += 1;
    }
  }
  assert.ok(checked > 150, `only ${checked} uses were checked`);
  // These names travel through variables, so nobody gives them values.
  for (const key of askedByProgram) if (!called.has(key)) assert.deepEqual(Object.values(formsOf(enLive[key] ?? '')).flatMap(placesOf), [], key);
});
