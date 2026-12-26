import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildPages, fillTemplate } from '../scripts/build-pages.js';
import { PROJECT, copyProject, put, runScript, snapshot, temporaryFolder } from './support/project-copy.js';

const page = { file: 'public/index.html', lang: 'en', home: '/' };
const fill = (template, still = {}, live = {}, markup = {}) => fillTemplate(template, { page, still, live, markup });
const PAGES = ['public/index.html', 'public/ru/index.html', 'public/guide.html', 'public/ru/guide.html'];

test('a template gets the texts of the page, of the program and of the address', () => {
  assert.equal(fill('<p lang="{{lang}}">{{a.b}} {{c.d}} {{a.b}}</p> {{home}}', { 'a.b': 'one' }, { 'c.d': 'two', 'not.used': 'x' }), '<p lang="en">one two one</p> /');
  assert.equal(fill('{{a.b}}', { 'a.b': '$& $1 {{c.d}}' }), '$&amp; $1 {{c.d}}', 'a text is not a template');
});

test('a text cannot break the markup or the script it stands in', () => {
  const text = '5 < 6 & "7" > 3 </script>';
  assert.equal(fill('<p title="{{a.b}}">', { 'a.b': text }), '<p title="5 &lt; 6 &amp; &quot;7&quot; &gt; 3 &lt;/script&gt;">');
  assert.equal(fill('{"name": {{"a.b"}}}', { 'a.b': text }), '{"name": "5 \\u003c 6 & \\"7\\" > 3 \\u003c/script>"}');
  assert.equal(JSON.parse(fill('{"name": {{"a.b"}}}', { 'a.b': text })).name, text);
});

test('ready markup goes into the page as it is, and only where three braces ask for it', () => {
  assert.equal(fill('<main>{{{body}}}</main> {{a.b}}', { 'a.b': '<b>' }, {}, { body: '<p>5 &lt; 6 {{a.b}}</p>' }), '<main><p>5 &lt; 6 {{a.b}}</p></main> &lt;b&gt;');
  assert.throws(() => fill('{{{body}}}', { body: '<p>' }), { message: 'public/index.html: no text for {{{body}}}' }, 'a text of the page is never markup');
  assert.throws(() => fill('{{body}}', {}, {}, { body: '<p>' }), { message: 'public/index.html: no text for {{body}}' });
  assert.throws(() => fill('', {}, {}, { body: '<p>' }), { message: 'public/index.html: texts nobody uses: body' });
});

test('a missing, a spare and a repeated text are errors that name it', () => {
  assert.throws(() => fill('{{a.b}} {{c.d}}', { 'a.b': 'x' }), { message: 'public/index.html: no text for {{c.d}}' });
  assert.throws(() => fill('{{"c.d"}}'), { message: 'public/index.html: no text for {{c.d}}' });
  assert.throws(() => fill('{{a.b}}', {}, { 'a.b': { one: '{n} step', other: '{n} steps' } }), { message: 'public/index.html: no text for {{a.b}}' }, 'plural forms have no place in a still page');
  assert.throws(() => fill('{{a.b}}', { 'a.b': 'x', 'c.d': 'y', 'e.f': 'z' }), { message: 'public/index.html: texts nobody uses: c.d, e.f' });
  assert.throws(() => fill('{{a.b}}', { 'a.b': 'x' }, { 'a.b': 'x' }), { message: 'public/index.html: texts written twice: a.b' });
  assert.throws(() => fill('{{home}}', { home: '/elsewhere' }), { message: 'public/index.html: texts written twice: home' });
  assert.equal(fill('{{a.b}}', { 'a.b': '' }), '', 'an empty text is still a text');
});

test('the pages in the project are the ones the template gives now', async () => {
  const pages = await buildPages();
  assert.deepEqual(pages.map(({ file }) => file), PAGES);
  for (const { file, html } of pages) {
    const lang = file.includes('/ru/') ? 'ru' : 'en';
    assert.match(html, new RegExp(`^<!doctype html>\\n<html lang="${lang}">`));
    assert.doesNotMatch(html, /\{\{[{">]?\w/, file);
    const saved = readFileSync(join(PROJECT, file), 'utf8').replaceAll('\r\n', '\n');
    assert.ok(saved === html, `${file} is out of date. Run: npm run build:pages`);
    const [, data] = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/);
    assert.equal(JSON.parse(data).inLanguage, lang);
  }
});

test('--check names the page that is out of date and writes nothing; the build repairs it', (t) => {
  const project = copyProject(temporaryFolder(t));
  const english = join(project, 'public', 'index.html');
  const russian = join(project, 'public', 'ru', 'index.html');
  assert.equal(runScript(project, 'build-pages.js').status, 0);
  const good = snapshot(project);
  const html = readFileSync(english, 'utf8');
  const check = () => runScript(project, 'build-pages.js', '--check');

  let result = check();
  assert.deepEqual([result.status, result.stdout.trim()], [0, 'Pages are up to date: 4']);
  put(project, { 'public/index.html': html.replaceAll('\n', '\r\n') });
  assert.equal(check().status, 0, 'git may have changed the ends of the lines');

  put(project, { 'public/index.html': html.replace('</html>', '</html >') });
  const damaged = snapshot(project);
  result = check();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^Out of date: public\/index\.html\. Run: npm run build:pages/);
  assert.deepEqual(snapshot(project), damaged);

  rmSync(join(project, 'public', 'ru'), { recursive: true });
  result = check();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^Out of date: public\/index\.html, public\/ru\/index\.html, public\/ru\/guide\.html\./);
  assert.equal(existsSync(russian), false);

  // The folder ru/ may hold more than the page, so only the pages are compared.
  assert.equal(runScript(project, 'build-pages.js').status, 0);
  const repaired = snapshot(project);
  for (const name of PAGES) assert.equal(repaired[name], good[name], name);
  assert.deepEqual(Object.keys(repaired).filter((name) => name.endsWith('.new')), [], 'no temporary files stay');
});

test('a text with an error stops the build and leaves the old pages', (t) => {
  const project = copyProject(temporaryFolder(t));
  const breaks = (files, message) => {
    put(project, files);
    const before = snapshot(project);
    const { status, stderr } = runScript(project, 'build-pages.js');
    assert.equal(status, 1);
    assert.match(stderr, message);
    assert.deepEqual(snapshot(project), before);
  };
  const template = readFileSync(join(project, 'src', 'pages', 'index.html'), 'utf8');
  // Both languages have the error. The English page is named even when its texts take longer to load.
  const english = readFileSync(join(project, 'src', 'pages', 'text.en.js'), 'utf8');
  breaks({
    'src/pages/index.html': '<!doctype html>\n{{no.such.text}}\n',
    'src/pages/text.en.js': `await new Promise((done) => setTimeout(done, 400));\n${english}`,
  }, /public\/index\.html: no text for \{\{no\.such\.text\}\}/);
  const guide = readFileSync(join(project, 'docs', 'student-guide.ru.md'), 'utf8');
  breaks({ 'src/pages/index.html': template, 'docs/student-guide.ru.md': `${guide}\n> A quotation\n` }, /docs\/student-guide\.ru\.md: line \d+: this kind of Markdown is not supported: > A quotation/);
});
