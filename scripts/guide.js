import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GLYPHS } from '../src/shared/glyphs.js';
import { escapeHtml, githubAnchor, parseMarkdown, renderInline } from './markdown.js';

export const LAB_URL = 'https://neural-network-digit-recognition.pikov.expert';
const PICTURES = '../public/';

/** A digit of 5×7 cells, the same as in the lab. */
const pixelDigit = (digit) => `<svg viewBox="0 0 5 7" aria-hidden="true"><path d="${GLYPHS[digit].flatMap((row, y) => [...row].map((cell, x) => (cell === '1' ? `M${x} ${y}h1v1h-1z` : ''))).join('')}"/></svg>`;

function pictureSize(path) {
  const bytes = readFileSync(path);
  if (bytes.toString('latin1', 1, 4) !== 'PNG') throw new Error(`Not a PNG picture: ${path}`);
  // The pictures are taken for screens with two dots in a pixel.
  return { width: bytes.readUInt32BE(16) / 2, height: bytes.readUInt32BE(20) / 2 };
}

const headingsOf = (blocks) => blocks.filter(({ type, level }) => type === 'heading' && level > 1);

/**
 * Turns docs/student-guide.md into the parts of the page. `english` is the same guide in English: both languages
 * get the anchors of the English headings, so a link to a section and the change of the language keep the place.
 */
export function renderGuide(source, { english = source, root }) {
  const blocks = parseMarkdown(source);
  const [title, ...rest] = blocks;
  if (title?.type !== 'heading' || title.level !== 1) throw new Error('The guide starts with its title');
  const headings = headingsOf(rest);
  const originals = headingsOf(parseMarkdown(english));
  const shape = (list) => list.map(({ level }) => level).join('');
  if (shape(headings) !== shape(originals)) throw new Error('The guides in two languages have different sections');
  const ids = originals.map(({ text }) => githubAnchor(text));
  if (new Set(ids).size !== ids.length) throw new Error('Two sections of the guide have the same name');
  headings.forEach((heading, index) => { heading.id = ids[index]; });
  const byAnchor = new Map(headings.map(({ text, id }) => [githubAnchor(text), id]));

  const link = (address) => {
    if (address.startsWith('#')) {
      const id = byAnchor.get(decodeURIComponent(address.slice(1)));
      if (!id) throw new Error(`There is no section ${address}`);
      return { href: `#${id}` };
    }
    if (address.startsWith(`${LAB_URL}/`)) return { href: address.slice(LAB_URL.length) };
    if (!address.startsWith('https://')) throw new Error(`An address the page cannot open: ${address}`);
    return { href: address, outside: true };
  };
  const inline = (text) => renderInline(text, link);
  const picture = ({ alt, src, caption }) => {
    if (!src.startsWith(PICTURES)) throw new Error(`A picture outside public/: ${src}`);
    const path = src.slice(PICTURES.length);
    const image = (name, theme) => {
      const { width, height } = pictureSize(join(root, 'public', name));
      return `<img class="${theme}" src="/${name}" alt="${escapeHtml(alt)}" width="${width}" height="${height}" loading="lazy">`;
    };
    return `<figure>${image(path, 'by-day')}${image(path.replace('.png', '.dark.png'), 'by-night')}${caption ? `<figcaption>${inline(caption)}</figcaption>` : ''}</figure>`;
  };
  const table = ({ head, rows }) => {
    const top = head.some(Boolean) ? `<thead><tr>${head.map((cell) => (cell ? `<th scope="col">${inline(cell)}</th>` : '<td></td>')).join('')}</tr></thead>` : '';
    // A column without a name holds the numbers of the parts on the picture.
    const numbered = !head[0];
    const line = (cells) => `<tr>${cells.map((cell, index) => (numbered && index === 0 ? `<td class="part">${pixelDigit(Number(cell))}<span class="unseen">${cell}</span></td>` : `<td>${inline(cell)}</td>`)).join('')}</tr>`;
    return `<div class="scroll"><table>${top}<tbody>${rows.map(line).join('')}</tbody></table></div>`;
  };
  const render = (block) => {
    if (block.type === 'heading') return `<h3 id="${block.id}">${inline(block.text)}</h3>`;
    if (block.type === 'list') return `<${block.ordered ? 'ol' : 'ul'}>${block.items.map((item) => `<li>${inline(item)}</li>`).join('')}</${block.ordered ? 'ol' : 'ul'}>`;
    if (block.type === 'picture') return picture(block);
    if (block.type === 'table') return table(block);
    return `<p>${inline(block.text)}</p>`;
  };

  const opening = [];
  const sections = [];
  for (const block of rest) {
    if (block.type === 'heading' && block.level === 2) sections.push({ ...block, body: [], parts: [] });
    else if (!sections.length) opening.push(render(block));
    else {
      if (block.type === 'heading') sections.at(-1).parts.push(block);
      sections.at(-1).body.push(render(block));
    }
  }
  if (sections.length > 9) throw new Error('The sections are numbered with one digit');
  return {
    title: title.text,
    opening: opening.join('\n'),
    contents: `<ol>${sections.map(({ id, text, parts }) => `<li><a href="#${id}">${inline(text)}</a>${parts.length ? `<ol>${parts.map((part) => `<li><a href="#${part.id}">${inline(part.text)}</a></li>`).join('')}</ol>` : ''}</li>`).join('')}</ol>`,
    body: sections.map(({ id, text, body }, index) => `<section aria-labelledby="${id}">\n<h2 id="${id}">${pixelDigit(index + 1)}${inline(text)}</h2>\n${body.join('\n')}\n</section>`).join('\n'),
  };
}
