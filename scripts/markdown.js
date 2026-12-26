/**
 * The part of Markdown the guide is written in: headings of three levels, paragraphs, lists of one level, tables,
 * pictures on a line of their own, **names**, `code` and links. Anything else stops the build with the number
 * of the line, so nothing reaches the page half rendered.
 */
const FOREIGN = /^(?:#{4,}|>|```|~~~|<|---|[*+] |\s)/;
const PICTURE = /^!\[([^\]]+)\]\((\S+)(?: "([^"]+)")?\)$/;
const ITEM = /^(?:(-)|\d+\.) (.+)$/;

export const escapeHtml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** The anchor GitHub gives to a heading. */
export const githubAnchor = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, '').replaceAll(' ', '-');

/** Splits the text into blocks: { type, line, … }. */
export function parseMarkdown(source) {
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  const blocks = [];
  let open = null;
  const add = (block, index) => {
    open = { ...block, line: index + 1 };
    blocks.push(open);
  };
  lines.forEach((line, index) => {
    const fail = (why) => { throw new Error(`line ${index + 1}: ${why}: ${line}`); };
    if (!line.trim()) { open = null; return; }
    if (FOREIGN.test(line)) fail('this kind of Markdown is not supported');
    const heading = line.match(/^(#{1,3}) (.+)$/);
    const picture = line.match(PICTURE);
    const item = line.match(ITEM);
    if (heading) {
      add({ type: 'heading', level: heading[1].length, text: heading[2] }, index);
      open = null;
    } else if (picture) {
      add({ type: 'picture', alt: picture[1], src: picture[2], caption: picture[3] ?? null }, index);
      open = null;
    } else if (item) {
      const ordered = !item[1];
      if (open?.type !== 'list') {
        if (open) fail('a list needs an empty line before it');
        add({ type: 'list', ordered, items: [] }, index);
      }
      if (open.ordered !== ordered) fail('a list has one kind of items');
      open.items.push(item[2]);
    } else if (line.startsWith('|')) {
      const cells = line.trim().slice(1, -1).split('|').map((cell) => cell.trim());
      if (!line.trim().endsWith('|')) fail('a row of a table ends with |');
      if (open?.type !== 'table') {
        if (open) fail('a table needs an empty line before it');
        add({ type: 'table', head: cells, rows: null }, index);
      } else if (cells.length !== open.head.length) fail(`the table has ${open.head.length} columns`);
      else if (!open.rows) {
        if (cells.some((cell) => !/^-{3,}$/.test(cell))) fail('the second row of a table is made of ---');
        open.rows = [];
      } else open.rows.push(cells);
    } else if (/^[#|!]/.test(line)) fail('this line is not finished');
    else if (open?.type === 'list') fail('an item of a list is one line');
    else if (open?.type === 'table') fail('a table ends with an empty line');
    else if (open?.type === 'paragraph') open.text += ` ${line}`;
    else add({ type: 'paragraph', text: line }, index);
  });
  for (const { type, rows, line } of blocks) if (type === 'table' && !rows?.length) throw new Error(`line ${line}: the table has no rows`);
  return blocks;
}

/** Names, code and links inside a line. `link` turns an address into { href, outside }. */
export function renderInline(text, link) {
  const anchor = (address, words) => {
    const { href, outside } = link(address);
    return `<a href="${escapeHtml(href)}"${outside ? ' target="_blank" rel="noopener"' : ''}>${words}</a>`;
  };
  return text.split(/(`[^`]+`)/).map((part) => {
    if (part.length > 1 && part.startsWith('`')) return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
    const html = part.split(/(\[[^\]]+\]\([^)\s]+\)|https:\/\/\S+)/).map((piece) => {
      const [, words, address] = piece.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/) ?? [];
      if (address) return anchor(address, escapeHtml(words));
      return piece.startsWith('https://') ? anchor(piece, escapeHtml(piece)) : escapeHtml(piece).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    }).join('');
    if (/`|\*\*|\]\(/.test(html)) throw new Error(`a mark without its pair: ${text}`);
    return html;
  }).join('');
}
