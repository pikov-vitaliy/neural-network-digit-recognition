import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderGuide } from '../scripts/guide.js';
import { parseMarkdown } from '../scripts/markdown.js';
import { DigitNetwork } from '../src/shared/neural-network.js';
import { CnnNetwork } from '../src/shared/cnn-network.js';
import { PROJECT, put, temporaryFolder } from './support/project-copy.js';
import en from '../src/pages/text.en.js';
import ru from '../src/pages/text.ru.js';
import enLive from '../public/js/locales/en.js';
import ruLive from '../public/js/locales/ru.js';

const read = (path) => readFileSync(join(PROJECT, path), 'utf8').replaceAll('\r\n', '\n');
const DOCUMENTS = { en: ['docs/student-guide.md', 'docs/teacher-guide.md', 'README.md', 'CHANGELOG.md'], ru: ['docs/student-guide.ru.md', 'docs/teacher-guide.ru.md', 'README.ru.md'] };
const TEXTS = { en: { ...en, ...enLive }, ru: { ...ru, ...ruLive } };
/** The switch of the map is written with signs, so its texts stand in the template itself. */
const SIGNS = [...read('src/pages/index.html').matchAll(/<button [^>]*>([^<{]+)<\/button>/g)].map(([, text]) => text);
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAGCAIAAABxZ0isAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');

/** The words of the page a name may stand for: 'One step: this is {digit}' is also 'One step: this is N'. */
function words(lang) {
  const texts = [...SIGNS, ...Object.values(TEXTS[lang])].flatMap((text) => (typeof text === 'string' ? [text] : Object.values(text)));
  return texts.map((text) => new RegExp(`^${text.split(/\{\w+\}/).map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('.+')}$`));
}

for (const lang of ['en', 'ru']) {
  test(`every name in bold is a name on the page (${lang})`, () => {
    const known = words(lang);
    for (const path of DOCUMENTS[lang]) {
      const names = [...read(path).matchAll(/\*\*([^*]+)\*\*/g)].map(([, name]) => name);
      // The steps of a lesson have titles of their own, each at the start of its line.
      const titles = new Set([...read(path).matchAll(/^\d+\. \*\*([^*]+)\*\*, \d/gm)].map(([, title]) => title));
      const strange = names.filter((name) => !titles.has(name) && !known.some((text) => text.test(name)));
      assert.deepEqual(strange, [], path);
      if (path !== 'CHANGELOG.md') assert.ok(names.length > 1, `${path} has names to check`);
    }
  });
}

test('the documents in two languages are built alike', () => {
  const shape = (path) => parseMarkdown(read(path)).map(({ type, level, items, head, rows, src }) => [type, level ?? items?.length ?? rows?.length, head?.length, src?.replace(/\.(en|ru)\.png$/, '')].join(' ').trim());
  for (const name of ['student-guide', 'teacher-guide']) assert.deepEqual(shape(`docs/${name}.ru.md`), shape(`docs/${name}.md`), name);
  const headings = (path) => read(path).match(/^#+ |^\| |^```|^- /gm);
  assert.deepEqual(headings('README.ru.md'), headings('README.md'));
});

test('the numbers in the documents are the numbers of the networks', () => {
  const mlp = new DigitNetwork();
  const { conv1, conv2, dense } = new CnnNetwork().toJSON().parameters;
  const size = (list) => list.reduce((sum, layer) => sum + layer.weights.length, 0);
  const biases = (list) => list.reduce((sum, layer) => sum + layer.biases.length, 0);
  const layers = [conv1, conv2, dense];
  const numbers = { mlp: [size(mlp.layers), biases(mlp.layers)], cnn: [size(layers), biases(layers)] };
  assert.deepEqual(numbers, { mlp: [4408, 38], cnn: [3784, 34] });
  const written = { en: (value) => value.toLocaleString('en-US'), ru: (value) => String(value) };
  for (const [lang, write] of Object.entries(written)) {
    const [guide, , readme] = DOCUMENTS[lang].map(read);
    for (const [weights, offsets] of Object.values(numbers)) {
      for (const value of [weights, offsets, weights + offsets]) assert.ok(readme.includes(write(value)), `${lang}: ${write(value)} in the README`);
      assert.ok(guide.includes(write(weights + offsets)), `${lang}: ${write(weights + offsets)} in the guide`);
    }
    assert.ok(guide.includes(write(numbers.mlp[0])));
  }
});

test('both guides have the same anchors, and every link inside leads to one', () => {
  const english = read('docs/student-guide.md');
  const pages = [english, read('docs/student-guide.ru.md')].map((source) => renderGuide(source, { english, root: PROJECT }));
  const [first, second] = pages.map(({ body }) => [...body.matchAll(/<h[23] id="([^"]+)"/g)].map(([, id]) => id));
  assert.deepEqual(second, first);
  assert.ok(first.includes('experiment-2-two-networks-on-equal-terms'));
  for (const { opening, contents, body } of pages) {
    const links = [...`${opening}${contents}${body}`.matchAll(/href="#([^"]+)"/g)].map(([, id]) => id);
    assert.ok(links.length > first.length);
    assert.deepEqual(links.filter((id) => !first.includes(id)), []);
  }
});

test('the pictures of the guides are in the project, for the day and for the night, and there are no others', () => {
  const used = ['docs/student-guide.md', 'docs/student-guide.ru.md'].flatMap((path) => [...read(path).matchAll(/\(\.\.\/public\/guide\/([^ )]+)/g)].map(([, name]) => name));
  assert.equal(used.length, 8);
  assert.deepEqual(readdirSync(join(PROJECT, 'public', 'guide')).sort(), used.flatMap((name) => [name, name.replace('.png', '.dark.png')]).sort());
  for (const path of ['README.md', 'README.ru.md']) {
    for (const [, name] of read(path).matchAll(/\((docs\/[^)#]+)\)/g)) assert.ok(existsSync(join(PROJECT, name)), `${path}: ${name}`);
  }
});

test('the page of a guide: sections with numbers, tables, pictures of two themes, links of the lab without its domain', (t) => {
  const root = temporaryFolder(t);
  put(root, { 'public/guide/a.png': PIXEL, 'public/guide/a.dark.png': PIXEL });
  const source = '# Title\n\nOpen https://neural-network-digit-recognition.pikov.expert/ru/ or [part](#second)\n\n## First\n\n![A cat](../public/guide/a.png "Its name")\n\n| | Part |\n|---|---|\n| 7 | **Draw** |\n\n## Second\n\n### Inner\n\n- [out](https://a.b/)\n';
  const guide = renderGuide(source, { root });
  assert.equal(guide.title, 'Title');
  assert.equal(guide.opening, '<p>Open <a href="/ru/">https://neural-network-digit-recognition.pikov.expert/ru/</a> or <a href="#second">part</a></p>');
  assert.equal(guide.contents, '<ol><li><a href="#first">First</a></li><li><a href="#second">Second</a><ol><li><a href="#inner">Inner</a></li></ol></li></ol>');
  assert.match(guide.body, /<figure><img class="by-day" src="\/guide\/a\.png" alt="A cat" width="5" height="3" loading="lazy"><img class="by-night" src="\/guide\/a\.dark\.png" alt="A cat" width="5" height="3" loading="lazy"><figcaption>Its name<\/figcaption><\/figure>/);
  assert.match(guide.body, /<thead><tr><td><\/td><th scope="col">Part<\/th><\/tr><\/thead><tbody><tr><td class="part"><svg[^>]*><path d="M0 0h1v1h-1z[^"]*"\/><\/svg><span class="unseen">7<\/span><\/td><td><strong>Draw<\/strong><\/td><\/tr>/);
  assert.match(guide.body, /<li><a href="https:\/\/a\.b\/" target="_blank" rel="noopener">out<\/a><\/li>/);
});

test('a guide with a mistake in it is refused', (t) => {
  const root = temporaryFolder(t);
  put(root, { 'public/guide/a.png': PIXEL, 'public/guide/text.png': 'not a picture', 'public/guide/text.dark.png': 'not a picture' });
  const refused = (source, message, options = {}) => assert.throws(() => renderGuide(source, { root, ...options }), { message }, source);
  refused('text', 'The guide starts with its title');
  refused('## Part', 'The guide starts with its title');
  refused('# T\n\n[a](#nowhere)', 'There is no section #nowhere');
  refused('# T\n\n[a](other.md)', 'An address the page cannot open: other.md');
  refused('# T\n\n## Same\n\n## Same', 'Two sections of the guide have the same name');
  refused('# T\n\n## One', 'The guides in two languages have different sections', { english: '# T\n\n## One\n\n### Two' });
  refused('# T\n\n![a](../docs/a.png)', 'A picture outside public/: ../docs/a.png');
  refused('# T\n\n![a](../public/guide/text.png)', /^Not a PNG picture: /);
  refused('# T\n\n![a](../public/guide/a.png)', /ENOENT.*a\.dark\.png/);
  refused(`# T\n\n${Array.from({ length: 10 }, (_, index) => `## Part ${index}`).join('\n\n')}`, 'The sections are numbered with one digit');
});
