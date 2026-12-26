#!/usr/bin/env node
// Static copy for a host without Node.js: public/ + src/shared/ -> <out>/ and <out>/shared/.
// The page asks only for its own files, so any static server works, from the root of a domain.
// Usage: node scripts/build-site.js [folder] [--check]   (default dist/site; --check only looks at the path)
// The folder is either inside dist/ of the project or outside the project. Sources and links are refused.
// The files of the owner stay, also those inside our folders: only files known by name are replaced or removed.
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Files of version 1.1.0 that the lab has no more. A file taken out of public/ or src/shared/ later belongs here too.
const GONE = ['cnn.css', 'cnn-lab.css', 'js/cnn-lab.js', 'guide/cnn.png', 'guide/mlp.png'];
// An earlier build is a folder with all three: a js/app.js alone may belong to any site.
const EARLIER = ['js/app.js', 'shared/neural-network.js', 'samples/manifest.json'];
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

function assertSafe() {
  const project = canonical(root);
  const target = canonical(out);
  const dist = canonical(join(root, 'dist'));
  if (dirname(target) === target) throw new Error(`The output folder is the root of a drive: ${out}`);
  if (inside(project, target)) throw new Error(`The output folder must not contain the project: ${out}`);
  if (inside(target, project) && !inside(target, dist)) throw new Error(`Inside the project only dist/ can take the output: ${out}`);
  if (target !== (process.platform === 'win32' ? out.toLowerCase() : out)) throw new Error(`The path to the output folder goes through a link: ${out}`);
  if (!existsSync(out)) return;
  const present = filesOf(out, 'output folder');
  if (target === canonical(join(root, 'dist', 'site')) || EARLIER.every((name) => present.includes(name))) return;
  // A first build that broke off may have left some files without the three. They are the very files of the project.
  const site = siteFiles();
  if (present.some((name) => !HOST_FILES.includes(name) && !(Object.hasOwn(site, name) && same(site[name], join(out, name))))) {
    throw new Error(`The output folder is not empty and holds no earlier build of the lab (${EARLIER.join(', ')}): ${out}`);
  }
}

function build() {
  const missing = REQUIRED.filter((name) => !existsSync(name.startsWith('shared/') ? join(root, 'src', name) : join(root, 'public', name)));
  if (missing.length) throw new Error(`The project lacks ${missing.join(', ')}. Nothing was changed in ${out}`);
  const site = siteFiles();
  mkdirSync(dirname(out), { recursive: true });
  // Next to the site, so that every file gets to its place by one renaming on the same disk.
  const ready = mkdtempSync(`${out}.new-`);
  try {
    prepare(site, ready);
    putInPlace(Object.keys(site), ready);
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

function putInPlace(names, ready) {
  let name;
  try {
    for (name of names) {
      mkdirSync(dirname(join(out, name)), { recursive: true });
      renameSync(join(ready, name), join(out, name));
    }
    for (name of GONE) rmSync(join(out, name), { force: true });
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
  assertSafe();
  if (checkOnly) console.log(`The path is fine: ${out}`);
  else build();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
