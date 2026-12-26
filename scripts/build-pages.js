/**
 * Builds the pages from their templates and texts, each in English and in Russian: the lab (public/index.html and
 * public/ru/index.html) and the guide (guide.html in the same folders). The text of the guide is docs/student-guide*.md.
 *
 *   node scripts/build-pages.js           write the pages
 *   node scripts/build-pages.js --check   compare them with the files, exit code 1 when a file is out of date
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderGuide } from './guide.js';
import { escapeHtml } from './markdown.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = 'https://github.com/pikov-vitaliy/neural-network-digit-recognition/blob/main/docs';
const LANGUAGES = [
  { lang: 'en', otherLang: 'ru', folder: '/', otherFolder: '/ru/', ending: '' },
  { lang: 'ru', otherLang: 'en', folder: '/ru/', otherFolder: '/', ending: '.ru' },
];

const load = async (path) => (await import(pathToFileURL(join(ROOT, path)))).default;
const read = async (path) => (await readFile(join(ROOT, path), 'utf8')).replaceAll('\r\n', '\n');
const readTemplate = async (name) => (await read(`src/pages/${name}.html`)).replace('{{>head}}', await read('src/pages/head.html'));

/**
 * Fills the template: {{key}} is a text of the page, {{"key"}} is a string of JSON, {{{key}}} is ready markup.
 * What is missing, spare or written twice is an error.
 */
export function fillTemplate(template, { page, still, live = {}, markup = {} }) {
  const { file, ...values } = page;
  const twice = Object.keys(still).filter((key) => key in live || key in values);
  if (twice.length) throw new Error(`${file}: texts written twice: ${twice.join(', ')}`);
  const used = new Set();
  const html = template.replace(/\{\{\{(\w+)\}\}\}|\{\{("?)([\w.]+)\2\}\}/g, (place, ready, quote, name) => {
    const key = ready ?? name;
    used.add(key);
    const text = ready ? markup[key] : values[key] ?? still[key] ?? live[key];
    if (typeof text !== 'string') throw new Error(`${file}: no text for ${ready ? `{{{${key}}}}` : `{{${key}}}`}`);
    if (ready) return text;
    return quote ? JSON.stringify(text).replaceAll('<', '\\u003c') : escapeHtml(text);
  });
  const spare = Object.keys({ ...still, ...markup }).filter((key) => !used.has(key));
  if (spare.length) throw new Error(`${file}: texts nobody uses: ${spare.join(', ')}`);
  return html;
}

async function buildLab({ lang, otherLang, folder, otherFolder }) {
  const file = `public${folder}index.html`;
  const page = { file, lang, otherLang, path: folder, otherPath: otherFolder, pathEn: '/', pathRu: '/ru/', guide: `${folder}guide.html` };
  const [template, still, live] = await Promise.all([readTemplate('index'), load(`src/pages/text.${lang}.js`), load(`public/js/locales/${lang}.js`)]);
  return { file, html: fillTemplate(template, { page, still, live }) };
}

async function buildGuide({ lang, otherLang, folder, otherFolder, ending }) {
  const file = `public${folder}guide.html`;
  const source = `docs/student-guide${ending}.md`;
  const [template, texts, english, text] = await Promise.all([readTemplate('guide'), load(`src/pages/guide.${lang}.js`), read('docs/student-guide.md'), read(source)]);
  let guide;
  try {
    guide = renderGuide(text, { english, root: ROOT });
  } catch (error) {
    throw new Error(`${source}: ${error.message}`, { cause: error });
  }
  const { title, ...markup } = guide;
  const page = {
    file, lang, otherLang, path: `${folder}guide.html`, otherPath: `${otherFolder}guide.html`, pathEn: '/guide.html', pathRu: '/ru/guide.html',
    lab: folder, teachers: `${DOCS}/teacher-guide${ending}.md`,
  };
  return { file, html: fillTemplate(template, { page, still: { ...texts, 'page.name': title }, markup }) };
}

/** One after another: when several pages have an error, it is always the first of them that is named. */
export async function buildPages() {
  const pages = [];
  for (const build of [buildLab, buildGuide]) {
    for (const language of LANGUAGES) pages.push(await build(language));
  }
  return pages;
}

async function main() {
  const check = process.argv.includes('--check');
  const stale = [];
  const pages = await buildPages();
  for (const { file, html } of pages) {
    const path = join(ROOT, file);
    if (check) {
      const current = await readFile(path, 'utf8').catch((error) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (current?.replaceAll('\r\n', '\n') !== html) stale.push(file);
      continue;
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.new`, html);
    await rename(`${path}.new`, path);
    console.log(`${file}: ${html.length} characters`);
  }
  if (!check) return;
  if (stale.length) {
    console.error(`Out of date: ${stale.join(', ')}. Run: npm run build:pages`);
    process.exitCode = 1;
  } else console.log(`Pages are up to date: ${pages.length}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
