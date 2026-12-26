#!/usr/bin/env node
// Static copy for a host without Node.js: public/ + src/shared/ -> <out>/ and <out>/shared/.
// The page asks only for its own files, so any static server works, from the root of a domain.
// Usage: node scripts/build-site.js [folder] [--check]   (default dist/site; --check only looks at the path)
// The folder is either inside dist/ of the project or outside the project. Sources and links are refused.
// The files of the owner stay, also those inside our folders: only files an earlier build has put there are replaced
// or removed. An owner's file where the site needs its own stops the build before anything has changed.
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Every build leaves the list of its files here, so the next one knows which files are its own. */
const LIST = 'site-files.json';
/** Another site may have a list of the same name. This one says whose it is. */
const SIGNATURE = { lab: 'neural-network-digit-recognition', format: 1 };
/** What 1.1.0 put on a site. It left no list. */
const FILES_1_1 = [
  'index.html', 'guide.html', 'styles.css', 'guide.css', 'cnn.css', 'cnn-lab.css', 'favicon.svg', 'og-image.jpg', 'guide/cnn.png', 'guide/mlp.png',
  ...['app', 'cnn-lab', 'cnn-view', 'dataset', 'input-controller', 'lab-state', 'model-store', 'network-view', 'teacher-view', 'training'].map((name) => `js/${name}.js`),
  ...['classes', 'cnn-network', 'image', 'neural-network', 'png'].map((name) => `shared/${name}.js`),
  'samples/manifest.json', ...Array.from({ length: 100 }, (_, index) => `samples/digit-${Math.floor(index / 10)}-0${index % 10}.png`),
];
/** A build of 1.1.0 is a folder with all three: a js/app.js alone may belong to any site. */
const MARKS_1_1 = ['js/app.js', 'shared/neural-network.js', 'samples/manifest.json'];
const HOST_FILES = ['.htaccess', 'robots.txt', 'sitemap.xml'];
const REQUIRED = ['index.html', 'ru/index.html', 'guide.html', 'ru/guide.html', 'styles.css', 'og-image.jpg',
  'og-image.ru.jpg', 'js/app.js', 'js/locales/en.js', 'js/locales/ru.js', 'fonts', 'shared/neural-network.js', 'samples/manifest.json'];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const out = resolve(args.find((arg) => arg !== '--check') || join(root, 'dist', 'site'));

/** The real path of the nearest existing folder plus the rest; letter case does not matter on Windows. */
function canonical(path) {
  let head = path;
  const tail = [];
  while (!existsSync(head)) {
    if (dirname(head) === head) throw new Error(`No such drive or root: ${path}`);
    tail.unshift(basename(head));
    head = dirname(head);
  }
  const real = join(realpathSync.native(head), ...tail);
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

/** The parent may end with a separator already (the root of a drive). */
const inside = (child, parent) => {
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return child === parent || child + sep === prefix || child.startsWith(prefix);
};

/** Every file inside, as 'js/app.js'. Through a link we would write or read somewhere else, so there must be none. */
function filesOf(folder, title) {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) throw new Error(`There is a link in the ${title}: ${path}`);
    return entry.isDirectory() ? filesOf(path, title).map((inner) => `${name}/${inner}`) : [name];
  });
}

/** The files of the site and where the project keeps them: { 'js/app.js': '<project>/public/js/app.js' }. */
function siteFiles() {
  const from = (folder, prefix) => filesOf(folder, 'project').map((name) => [prefix + name, join(folder, name)]);
  return Object.fromEntries([...from(join(root, 'public'), ''), ...from(join(root, 'src', 'shared'), 'shared/')]);
}

const same = (one, other) => readFileSync(one).equals(readFileSync(other));
const sumOf = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

function assertPath(target) {
  const project = canonical(root);
  if (dirname(target) === target) throw new Error(`The output folder is the root of a drive: ${out}`);
  if (inside(project, target)) throw new Error(`The output folder must not contain the project: ${out}`);
  if (inside(target, project) && !inside(target, canonical(join(root, 'dist')))) throw new Error(`Inside the project only dist/ can take the output: ${out}`);
  if (target !== (process.platform === 'win32' ? out.toLowerCase() : out)) throw new Error(`The path to the output folder goes through a link: ${out}`);
}

/**
 * Tells which of the files that are there now stands in the place of a name. On most disks of Windows and macOS
 * RU/Index.HTML is the place of ru/index.html, on others it is another file: the disk itself is asked.
 */
function finder(present) {
  const names = new Set(present);
  const fileAt = (name) => lstatSync(join(out, name), { bigint: true });
  return (name) => {
    if (names.has(name) || !existsSync(join(out, name))) return names.has(name) ? name : undefined;
    const { dev, ino } = fileAt(name);
    return present.filter((other) => other.toLowerCase() === name.toLowerCase()).find((other) => fileAt(other).ino === ino && fileAt(other).dev === dev);
  };
}

/** The files an earlier build has put there, or null when there was none. */
function earlierFiles(at) {
  if (!at(LIST)) return MARKS_1_1.every(at) ? FILES_1_1 : null;
  const path = join(out, LIST);
  let list;
  try {
    list = JSON.parse(readFileSync(path, 'utf8'));
  } catch (cause) {
    throw new Error(`Cannot read the list of the earlier build: ${path} (${cause.message})`, { cause });
  }
  const { lab, format, files, pending = {} } = list ?? {};
  const areTexts = (values) => values.every((value) => typeof value === 'string');
  if (lab !== SIGNATURE.lab || format !== SIGNATURE.format || !Array.isArray(files) || !areTexts(files) || !pending || !areTexts(Object.values(pending))) {
    throw new Error(`This is not a list of the earlier build: ${path}`);
  }
  // That build broke off. A file it was only going to put there is its own if it is that very file.
  const arrived = Object.keys(pending).filter((name) => at(name) && sumOf(join(out, name)) === pending[name]);
  return [...files, ...arrived];
}

/** A file on the way to `name`, or a folder in its place. */
function obstacle(name) {
  const parts = name.split('/');
  for (let count = 1; count <= parts.length; count += 1) {
    const path = join(out, ...parts.slice(0, count));
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return null;
    if (entry.isDirectory() !== count < parts.length) return path;
  }
  return null;
}

/**
 * Looks at the output folder and changes nothing. Returns the files of the earlier build that are still there, those of them
 * the new one does not need, and the files the new one adds.
 */
function inspect(site) {
  const target = canonical(out);
  assertPath(target);
  if (!existsSync(out)) return { earlier: [], gone: [], added: Object.keys(site) };
  const present = filesOf(out, 'output folder');
  const at = finder(present);
  const own = target === canonical(join(root, 'dist', 'site'));
  const earlier = earlierFiles(at) ?? (own ? FILES_1_1 : null);
  const ours = new Set((earlier ?? []).map(at).filter(Boolean));
  const taken = new Map(Object.entries(site).filter(([name]) => at(name)).map(([name, source]) => [at(name), source]));
  // The very file of the project is in nobody's way.
  const strange = present.filter((name) => name !== at(LIST) && !ours.has(name) && !(taken.has(name) && same(taken.get(name), join(out, name))));
  if (!earlier && strange.some((name) => !HOST_FILES.includes(name))) {
    throw new Error(`The output folder is not empty and holds no earlier build of the lab: ${out}`);
  }
  const inTheWay = [...new Set([...strange.filter((name) => !own && taken.has(name)), ...[...Object.keys(site), LIST].map(obstacle).filter(Boolean)])];
  if (inTheWay.length) throw new Error(`The site needs these places, and what is there now is not from an earlier build: ${inTheWay.join(', ')}. Nothing was changed in ${out}`);
  return { earlier: [...ours], gone: [...ours].filter((name) => !taken.has(name)), added: Object.keys(site).filter((name) => !ours.has(at(name))) };
}

function build(site, found) {
  const missing = REQUIRED.filter((name) => !existsSync(name.startsWith('shared/') ? join(root, 'src', name) : join(root, 'public', name)));
  if (missing.length) throw new Error(`The project lacks ${missing.join(', ')}. Nothing was changed in ${out}`);
  mkdirSync(dirname(out), { recursive: true });
  // Next to the site, so that every file gets to its place by one renaming on the same disk.
  const ready = mkdtempSync(`${out}.new-`);
  try {
    prepare(site, ready);
    putInPlace(Object.keys(site), found, ready);
    console.log(`Static copy: ${out} (${Object.keys(site).length} files)`);
  } finally {
    removeTemporary(ready);
  }
}

function prepare(site, ready) {
  for (const [name, source] of Object.entries(site)) {
    const copy = join(ready, name);
    try {
      mkdirSync(dirname(copy), { recursive: true });
      copyFileSync(source, copy);
      if (!same(source, copy)) throw new Error(`The copy differs from ${source}`);
    } catch (error) {
      throw new Error(`Cannot prepare ${name}: ${error.message}. Nothing was changed in ${out}`, { cause: error });
    }
  }
}

function putInPlace(names, { earlier, gone, added }, ready) {
  const move = (name) => {
    mkdirSync(dirname(join(out, name)), { recursive: true });
    renameSync(join(ready, name), join(out, name));
  };
  const writeList = (list) => {
    writeFileSync(join(ready, LIST), `${JSON.stringify({ ...SIGNATURE, ...list }, null, 1)}\n`);
    move(LIST);
  };
  let name = LIST;
  try {
    // Should this build break off, the next one has to know the files of both.
    writeList({ files: earlier, pending: Object.fromEntries(added.map((file) => [file, sumOf(join(ready, file))])) });
    for (name of names) move(name);
    for (name of gone) rmSync(join(out, name), { force: true });
    name = LIST;
    writeList({ files: names });
  } catch (error) {
    throw new Error(`Stopped at ${name}: ${error.message}\n${out} is only partly updated. Remove the cause and run the build again.`, { cause: error });
  }
}

/** Its failure is told apart and does not hide why the build itself has failed. */
function removeTemporary(folder) {
  try {
    rmSync(folder, { recursive: true, maxRetries: 3 });
  } catch (error) {
    console.error(`Remove the temporary folder yourself: ${folder} (${error.message})`);
    process.exitCode = 1;
  }
}

try {
  const site = siteFiles();
  const found = inspect(site);
  if (checkOnly) console.log(`The path is fine: ${out}`);
  else build(site, found);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
