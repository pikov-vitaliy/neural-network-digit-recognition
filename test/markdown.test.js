import test from 'node:test';
import assert from 'node:assert/strict';
import { githubAnchor, parseMarkdown, renderInline } from '../scripts/markdown.js';

const blocks = (source) => parseMarkdown(source).map(({ line, ...block }) => block);
const outside = (href) => ({ href, outside: true });
const inline = (text) => renderInline(text, outside);

test('a text falls into headings, paragraphs, lists, tables and pictures', () => {
  assert.deepEqual(blocks('# One\n\nFirst line\nsecond line\n\n- a\n- b\n\n1. c\n2. d\n\n## Two\n| x | y |\n|---|---|\n| 1 |  |\n\n![A cat](cat.png "Its name")\n![A dog](dog.png)\n'), [
    { type: 'heading', level: 1, text: 'One' },
    { type: 'paragraph', text: 'First line second line' },
    { type: 'list', ordered: false, items: ['a', 'b'] },
    { type: 'list', ordered: true, items: ['c', 'd'] },
    { type: 'heading', level: 2, text: 'Two' },
    { type: 'table', head: ['x', 'y'], rows: [['1', '']] },
    { type: 'picture', alt: 'A cat', src: 'cat.png', caption: 'Its name' },
    { type: 'picture', alt: 'A dog', src: 'dog.png', caption: null },
  ]);
  assert.deepEqual(parseMarkdown('\n\n# One\r\n\r\ntext').map(({ line }) => line), [3, 5]);
  assert.deepEqual(blocks('**Bold** opens this line'), [{ type: 'paragraph', text: '**Bold** opens this line' }]);
});

test('what the page cannot show stops the build with the number of the line', () => {
  const refused = [
    ['text\n\n> quotation', /^line 3: this kind of Markdown is not supported: > quotation$/],
    ['#### four', /^line 1: this kind/], ['```\ncode\n```', /^line 1: this kind/], ['<b>tag</b>', /^line 1: this kind/],
    ['* item', /^line 1: this kind/], ['+ item', /^line 1: this kind/], ['---', /^line 1: this kind/],
    ['- item\n  its second line', /^line 2: this kind/], ['\tcode', /^line 1: this kind/],
    ['- item\nits second line', /^line 2: an item of a list is one line/],
    ['- item\n1. another', /^line 2: a list has one kind of items/],
    ['text\n- item', /^line 2: a list needs an empty line before it/],
    ['text\n| a |', /^line 2: a table needs an empty line before it/],
    ['| a | b |\n| 1 | 2 |', /^line 2: the second row of a table is made of ---/],
    ['| a | b |\n|---|---|\n| 1 |', /^line 3: the table has 2 columns/],
    ['| a |\n|---|\n| 1', /^line 3: a row of a table ends with \|/],
    ['| a |\n|---|\n| 1 |\ntext', /^line 4: a table ends with an empty line/],
    ['| a |\n|---|', /^line 1: the table has no rows/], ['| a |', /^line 1: the table has no rows/],
    ['#One', /^line 1: this line is not finished/], ['![A cat](cat.png', /^line 1: this line is not finished/],
  ];
  for (const [source, message] of refused) assert.throws(() => parseMarkdown(source), { message }, source);
});

test('inside a line there are names, code and links, and nothing else becomes markup', () => {
  assert.equal(inline('Press **Train** & `a < b`'), 'Press <strong>Train</strong> &amp; <code>a &lt; b</code>');
  assert.equal(inline('`**not bold**` and `[no](link)`'), '<code>**not bold**</code> and <code>[no](link)</code>');
  assert.equal(inline('see [the "site"](https://a.b/c?d=1&e=2)'), 'see <a href="https://a.b/c?d=1&amp;e=2" target="_blank" rel="noopener">the &quot;site&quot;</a>');
  assert.equal(inline('see https://a.b/c'), 'see <a href="https://a.b/c" target="_blank" rel="noopener">https://a.b/c</a>');
  assert.equal(renderInline('[part](#part)', () => ({ href: '#other' })), '<a href="#other">part</a>');
  for (const text of ['an **open name', 'an `open code', 'a [link](with space)']) assert.throws(() => inline(text), { message: `a mark without its pair: ${text}` });
});

test('the anchors are those of GitHub', () => {
  assert.equal(githubAnchor('Experiment 2. Two networks on equal terms'), 'experiment-2-two-networks-on-equal-terms');
  assert.equal(githubAnchor('The network gives 99%. Is the answer right?'), 'the-network-gives-99-is-the-answer-right');
  assert.equal(githubAnchor('Опыт 1. Что получает сеть'), 'опыт-1-что-получает-сеть');
  assert.equal(githubAnchor('Свёрточная сеть – изнутри'), 'свёрточная-сеть--изнутри');
});
