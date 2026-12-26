import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { basename, dirname, join, parse, relative } from 'node:path';
import { copyProject, fillGaps, put, runBroken, runScript, snapshot, temporaryFolder } from './support/project-copy.js';

// Without any of these the site is not complete. The guides and the Russian picture are made apart from the program.
const NEEDED = ['index.html', 'ru/index.html', 'guide.html', 'ru/guide.html', 'styles.css', 'og-image.jpg', 'og-image.ru.jpg',
  'js/app.js', 'js/locales/en.js', 'js/locales/ru.js', 'samples/manifest.json'];

/** By these three together a build of 1.1.0 is recognised. */
const EARLIER = { 'js/app.js': 'old', 'shared/neural-network.js': 'old', 'samples/manifest.json': 'old' };
const encoded = (files) => Object.fromEntries(Object.entries(files).map(([name, body]) => [name, Buffer.from(body).toString('base64')]));

function openProject(t) {
  const base = temporaryFolder(t);
  const project = copyProject(base);
  fillGaps(join(project, 'public'), NEEDED);
  return {
    base, project, build: (...args) => runScript(project, 'build-site.js', ...args),
    buildBroken: (breakage, ...args) => runBroken(breakage, project, 'build-site.js', ...args),
  };
}

/** What the site must consist of: public/ as it is and src/shared/ under shared/. */
function expectedSite(project) {
  const shared = Object.entries(snapshot(join(project, 'src', 'shared'))).map(([name, body]) => [`shared/${name}`, body]);
  return { ...snapshot(join(project, 'public')), 'shared/': null, ...Object.fromEntries(shared) };
}
const fileCount = (files) => Object.values(files).filter((body) => body !== null).length;

/** The files of a site and, apart from them, the list the build has left there. It has to name these very files. */
function readSite(site) {
  const { 'site-files.json': list, ...files } = snapshot(site);
  return { files, list: list === undefined ? null : JSON.parse(Buffer.from(list, 'base64').toString('utf8')).sort() };
}
const namesOf = (files) => Object.keys(files).filter((name) => files[name] !== null).sort();

test('the site is public/ with the shared modules, whole and byte for byte', (t) => {
  const { base, project, build } = openProject(t);
  const site = join(base, 'new', 'site');
  const { status, stdout, stderr } = build(site);
  assert.deepEqual([status, stderr], [0, '']);
  const { files, list } = readSite(site);
  assert.deepEqual(files, expectedSite(project));
  assert.deepEqual(list, namesOf(files));
  assert.deepEqual(readdirSync(join(base, 'new')), ['site'], 'the temporary folder is gone');
  for (const name of [...NEEDED, 'shared/neural-network.js', 'shared/cnn-network.js', 'fonts/golos-text.woff2', 'samples/digit-9-09.png']) assert.ok(files[name], name);
  assert.ok(stdout.includes(`${site} (${fileCount(files)} files)`), stdout);
});

test('without an address the site goes to dist/site', (t) => {
  const { project, build } = openProject(t);
  put(project, { 'dist/site/cnn.css': 'old', 'dist/site/notes.txt': 'mine', 'dist/other/file.txt': 'other' });
  assert.equal(build().status, 0);
  assert.deepEqual(readSite(join(project, 'dist', 'site')).files, { ...expectedSite(project), 'notes.txt': Buffer.from('mine').toString('base64') });
  assert.equal(readFileSync(join(project, 'dist', 'other', 'file.txt'), 'utf8'), 'other');
});

test('a new version removes the files the lab has given up and touches nothing else', (t) => {
  const { base, project, build } = openProject(t);
  const site = join(base, 'site');
  // Version 1.1.0 put the last three there; 2.0 has them no more.
  const old = { ...EARLIER, 'index.html': 'old', 'styles.css': 'old', 'cnn.css': 'old', 'cnn-lab.css': 'old', 'js/cnn-lab.js': 'old' };
  const owner = {
    '.htaccess': 'Options -Indexes\n', 'robots.txt': 'User-agent: *\n', 'sitemap.xml': '<urlset/>', 'cover.webp': 'picture',
    'release/1.1.0/js/app.js': 'saved', 'release/1.1.0/cnn.css': 'saved', 'release/note.txt': 'saved',
    // Among our own files, some with names we use elsewhere.
    'js/counter.js': 'mine', 'js/cnn.css': 'mine', 'shared/cnn-lab.css': 'mine', 'samples/digit-x.png': 'mine', 'guide/cover.png': 'mine',
    'ru/more/index.html': 'mine', 'fonts/own.woff2': 'mine',
  };
  put(site, { ...old, ...owner });
  assert.equal(build(site).status, 0);

  const { files, list } = readSite(site);
  for (const name of ['cnn.css', 'cnn-lab.css', 'js/cnn-lab.js']) assert.equal(name in files, false, name);
  assert.deepEqual(list, namesOf(expectedSite(project)), 'the files of the owner are not in the list');
  const folders = { 'release/': null, 'release/1.1.0/': null, 'release/1.1.0/js/': null, 'ru/more/': null };
  assert.deepEqual(files, { ...expectedSite(project), ...encoded(owner), ...folders });
  assert.deepEqual(readdirSync(base).sort(), ['project', 'site'], 'the temporary folder is gone');

  assert.equal(build(site).status, 0);
  assert.deepEqual(readSite(site), { files, list }, 'the second build gives the same');
});

test('every file of 1.1.0 is known by name', (t) => {
  const { base, project, build } = openProject(t);
  const site = join(base, 'site');
  // Counted in the published package of 1.1.0: public/ without the samples, src/shared/ and a hundred pictures.
  const names = ['index.html', 'guide.html', 'guide.css', 'styles.css', 'cnn.css', 'cnn-lab.css', 'favicon.svg', 'og-image.jpg', 'guide/cnn.png', 'guide/mlp.png',
    'js/app.js', 'js/cnn-lab.js', 'js/cnn-view.js', 'js/dataset.js', 'js/input-controller.js', 'js/lab-state.js', 'js/model-store.js', 'js/network-view.js',
    'js/teacher-view.js', 'js/training.js', 'shared/classes.js', 'shared/cnn-network.js', 'shared/image.js', 'shared/neural-network.js', 'shared/png.js',
    'samples/manifest.json', 'samples/digit-0-00.png', 'samples/digit-4-07.png', 'samples/digit-9-09.png'];
  put(site, Object.fromEntries(names.map((name) => [name, 'old'])));
  const { status, stderr } = build(site);
  assert.deepEqual([status, stderr], [0, '']);
  assert.deepEqual(readSite(site).files, expectedSite(project));
});

test('a file of the owner where the site needs its own stops the build before anything changes', (t) => {
  const { base, project, build } = openProject(t);
  const site = join(base, 'site');
  const cases = [
    ['a page 1.1.0 did not have', { ...EARLIER, 'ru/index.html': 'mine', 'js/dom.js': 'mine' }, ['js/dom.js', 'ru/index.html']],
    ['a file instead of a folder', { ...EARLIER, ru: 'mine' }, ['ru']],
    ['a folder instead of a file', { ...EARLIER, 'styles.css/note.txt': 'mine' }, ['styles.css']],
    ['a folder where the list belongs', { ...EARLIER, 'site-files.json/note.txt': 'mine' }, ['site-files.json']],
  ];
  for (const [name, files, places] of cases) {
    rmSync(site, { recursive: true, force: true });
    put(site, files);
    const before = snapshot(base);
    const { status, stdout, stderr } = build(site);
    assert.deepEqual([status, stdout], [1, ''], name);
    const [, listed] = /^The site needs these places, and what is there now is not from an earlier build: (.*)\. Nothing was changed in /.exec(stderr) ?? [null, stderr];
    assert.deepEqual(listed.split(', ').map((place) => relative(site, place.includes(site) ? place : join(site, place)).replaceAll('\\', '/')).sort(), places, name);
    assert.deepEqual(snapshot(base), before, name);
  }
  rmSync(site, { recursive: true });
  put(site, { ...EARLIER, 'ru/index.html': readFileSync(join(project, 'public', 'ru', 'index.html')) });
  assert.equal(build(site).status, 0, 'the very file of the project is in nobody\'s way');
});

test('from 2.0 on the list of the earlier build tells its files from those of the owner', (t) => {
  const { base, project, build } = openProject(t);
  const site = join(base, 'site');
  put(project, { 'public/js/given-up.js': 'old' });
  assert.equal(build(site).status, 0);
  rmSync(join(project, 'public', 'js', 'given-up.js'));
  // 1.1.0 had a cnn.css too, but this one has come after 2.0.
  put(site, { 'cnn.css': 'mine' });
  put(base, { 'outside.txt': 'mine' });
  put(site, { 'site-files.json': JSON.stringify([...readSite(site).list, '../outside.txt', 'never/was/here.js']) });
  assert.equal(build(site).status, 0);
  const { files, list } = readSite(site);
  assert.deepEqual(files, { ...expectedSite(project), ...encoded({ 'cnn.css': 'mine' }) });
  assert.deepEqual(list, namesOf(expectedSite(project)));
  assert.equal(readFileSync(join(base, 'outside.txt'), 'utf8'), 'mine', 'a list leads nowhere outside the site');

  put(project, { 'public/js/new-part.js': 'new' });
  put(site, { 'js/new-part.js': 'mine' });
  const before = snapshot(base);
  const refused = build(site);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /is not from an earlier build: js\/new-part\.js\. Nothing was changed/);
  assert.deepEqual(snapshot(base), before);
});

test('a damaged list of the earlier build is refused, and the site stays', (t) => {
  const { base, build } = openProject(t);
  const site = join(base, 'site');
  for (const [body, reason] of [['["index.html"', /^Cannot read the list of the earlier build: .*site-files\.json \(/], ['{}', /^This is not a list of the earlier build: .*site-files\.json/], ['["index.html", 5]', /^This is not a list/]]) {
    rmSync(site, { recursive: true, force: true });
    put(site, { ...EARLIER, 'site-files.json': body });
    const before = snapshot(base);
    const { status, stderr } = build(site);
    assert.equal(status, 1, body);
    assert.match(stderr, reason);
    assert.deepEqual(snapshot(base), before);
  }
});

test('a folder with nothing but the settings of the host is accepted', (t) => {
  const { base, build } = openProject(t);
  const site = join(base, 'site');
  put(site, { '.htaccess': 'a', 'robots.txt': 'b', 'sitemap.xml': 'c' });
  assert.equal(build(site).status, 0);
  assert.equal(readFileSync(join(site, '.htaccess'), 'utf8'), 'a');
});

test('--check looks at the path and writes nothing', (t) => {
  const { base, build } = openProject(t);
  const site = join(base, 'site');
  put(site, { ...EARLIER, 'cnn.css': 'old' });
  const before = snapshot(base);
  const good = build(site, '--check');
  assert.deepEqual([good.status, good.stdout.trim()], [0, `The path is fine: ${site}`]);
  assert.equal(build('--check', join(base, 'project')).status, 1);
  assert.deepEqual(snapshot(base), before);
});

test('a project with a part missing builds nothing and names the part', (t) => {
  const { base, project, build } = openProject(t);
  const site = join(base, 'site');
  put(site, { ...EARLIER, 'index.html': 'old' });
  const before = snapshot(site);
  const parts = [...NEEDED.map((name) => [name, join(project, 'public', name)]), ['fonts', join(project, 'public', 'fonts')], ['shared/neural-network.js', join(project, 'src', 'shared', 'neural-network.js')]];
  for (const [name, path] of parts) {
    const folder = dirname(path);
    const saved = name === 'fonts' ? null : readFileSync(path);
    rmSync(path, { recursive: true });
    const { status, stderr } = build(site);
    assert.equal(status, 1, name);
    assert.ok(stderr.startsWith(`The project lacks ${name}. Nothing was changed`), `${name}: ${stderr}`);
    if (saved) put(folder, { [basename(path)]: saved });
    else put(path, { 'stand-in.woff2': 'font' });
  }
  assert.deepEqual(snapshot(site), before);
  assert.equal(build(site).status, 0, 'with every part back the same folder is built');
});

test('folders that are not for the site are refused, and nothing in them changes', (t) => {
  const { base, project, build } = openProject(t);
  put(base, {
    'foreign/index.html': 'the site of somebody else', 'foreign/js/main.js': 'x', 'foreign/guide/a.txt': 'x',
    'only-hidden/.git/config': 'x', 'released/release/note.txt': 'x', 'released/.htaccess': 'x', 'file.txt': 'x',
  });
  put(project, { 'dist/readme.txt': 'x', 'dist/other/index.html': 'x', 'docs/index.html': 'x', 'dist-old/js/app.js': 'x' });
  // Two of the three files prove nothing: any site may have a js/app.js.
  const marks = Object.keys(EARLIER);
  const partial = marks.map((absent, index) => {
    put(join(base, `partial-${index}`), { ...Object.fromEntries(marks.filter((name) => name !== absent).map((name) => [name, 'x'])), 'index.html': 'x' });
    return join(base, `partial-${index}`);
  });
  const before = snapshot(base);
  const inProject = /^Inside the project only dist\/ can take the output/;
  const contains = /^The output folder must not contain the project/;
  const foreign = /^The output folder is not empty and holds no earlier build of the lab/;
  const cases = [
    [join(base, 'foreign'), foreign], [join(base, 'only-hidden'), foreign], [join(base, 'released'), foreign],
    [join(project, 'dist'), foreign], [join(project, 'dist', 'other'), foreign], ...partial.map((folder) => [folder, foreign]),
    [project, contains], [base, contains],
    [join(project, 'src'), inProject], [join(project, 'src', 'shared'), inProject], [join(project, 'public'), inProject], [join(project, 'public', 'new'), inProject],
    [join(project, 'docs'), inProject], [join(project, 'dist-old'), inProject], [join(project, 'new'), inProject],
    [join(project, 'dist', '..', 'public'), inProject], ['public', inProject],
    [join(base, 'file.txt'), /ENOTDIR|not a directory/],
    // Windows does not tell capital letters from small ones.
    ...(process.platform === 'win32' ? [[join(project, 'SRC'), inProject], [project.toUpperCase(), contains]] : []),
  ];
  for (const [folder, reason] of cases) {
    const { status, stdout, stderr } = build(folder);
    assert.equal(status, 1, `${folder}: ${stdout}`);
    assert.match(stderr, reason, folder);
    assert.equal(stdout, '', folder);
  }
  assert.deepEqual(snapshot(base), before);
});

test('until the new version is ready as a whole the site is not touched', (t) => {
  const { base, build, buildBroken } = openProject(t);
  const site = join(base, 'site');
  put(site, { ...EARLIER, 'cnn.css': 'old', 'index.html': 'old' });
  const before = snapshot(base);
  // One of the last files: the ones before it are ready by then.
  for (const breakage of [{ call: 'copyFileSync', file: 'shared/upload.js' }, { call: 'copyFileSync', file: 'shared/upload.js', damage: true }]) {
    const { status, stdout, stderr } = buildBroken(breakage, site);
    assert.deepEqual([status, stdout], [1, ''], stderr);
    assert.match(stderr, /shared[\\/]upload\.js/);
    assert.match(stderr, /Nothing was changed in .*site/);
    assert.deepEqual(snapshot(base), before);
  }
  assert.equal(build(site).status, 0);
});

test('a build broken off in the middle names the file and what to do; the next one completes it', (t) => {
  const { base, project, build, buildBroken } = openProject(t);
  const site = join(base, 'site');
  const whole = expectedSite(project);
  const cases = [
    ['an earlier version', { ...EARLIER, 'cnn.css': 'old', 'styles.css': 'old', 'js/counter.js': 'mine' }, { call: 'renameSync', file: 'styles.css' }],
    ['an old file that cannot be removed', { ...EARLIER, 'cnn.css': 'old', 'js/counter.js': 'mine' }, { call: 'rmSync', file: 'site/cnn.css' }],
    ['an empty folder', { '.htaccess': 'mine' }, { call: 'renameSync', file: 'js/app.js' }],
    ['no folder', {}, { call: 'renameSync', file: 'styles.css' }],
    ['a list that cannot be written', { ...EARLIER, 'cnn.css': 'old', 'js/counter.js': 'mine' }, { call: 'renameSync', file: 'site-files.json' }],
  ];
  for (const [name, files, breakage] of cases) {
    rmSync(site, { recursive: true, force: true });
    put(site, files);
    const { status, stdout, stderr } = buildBroken(breakage, site);
    assert.deepEqual([status, stdout], [1, ''], name);
    const file = breakage.file.replace('site/', '');
    assert.ok(stderr.startsWith(`Stopped at ${file}: EPERM`), `${name}: ${stderr}`);
    assert.ok(stderr.includes(`${site} is only partly updated. Remove the cause and run the build again.`), stderr);
    // The files come from a neighbour of the site: moving from another disk would not be one renaming.
    if (breakage.call === 'renameSync') assert.ok(stderr.includes(`'${site}.new-`), stderr);
    assert.deepEqual(readdirSync(base).sort(), ['project', 'site'], 'the temporary folder is gone');

    const { files: partly } = readSite(site);
    const owner = encoded(Object.fromEntries(Object.entries(files).filter(([, body]) => body === 'mine')));
    if (file in whole && breakage.call === 'renameSync') assert.notEqual(partly[file], whole[file]);
    for (const [path, body] of Object.entries(partly)) {
      assert.ok([whole[path], owner[path], encoded(files)[path]].includes(body), `${name}: ${path} is neither old nor new`);
    }
    assert.equal(build(site).status, 0, name);
    assert.deepEqual(readSite(site), { files: { ...whole, ...owner }, list: namesOf(whole) }, name);
  }
});

test('after a break-off the next version of the lab still knows the files of both', (t) => {
  const { base, project, build, buildBroken } = openProject(t);
  const site = join(base, 'site');
  put(site, { ...EARLIER, 'cnn.css': 'old', 'styles.css': 'old' });
  put(project, { 'public/js/short-lived.js': 'one version only' });
  assert.equal(buildBroken({ call: 'renameSync', file: 'styles.css' }, site).status, 1);
  assert.ok('js/short-lived.js' in readSite(site).files, 'the break came after this file');
  // By the time of the next build the file is gone from the lab, and another one has changed.
  rmSync(join(project, 'public', 'js', 'short-lived.js'));
  put(project, { 'public/js/dom.js': 'changed since' });
  const { status, stderr } = build(site);
  assert.deepEqual([status, stderr], [0, '']);
  assert.deepEqual(readSite(site).files, expectedSite(project));
});

test('a first build broken off is not a licence to overwrite what the owner has put there since', (t) => {
  const { base, build, buildBroken } = openProject(t);
  const site = join(base, 'site');
  mkdirSync(site);
  for (const files of [{ 'index.html': 'mine' }, { 'about.html': 'mine', 'index.html': 'mine' }, { constructor: 'mine' }]) {
    rmSync(site, { recursive: true });
    assert.equal(buildBroken({ call: 'renameSync', file: 'js/app.js' }, site).status, 1);
    put(site, files);
    const before = snapshot(base);
    const { status, stderr } = build(site);
    assert.equal(status, 1);
    assert.match(stderr, /^The output folder is not empty and holds no earlier build of the lab/);
    assert.deepEqual(snapshot(base), before);
  }
});

test('a temporary folder that cannot be removed is named, the site is ready all the same', (t) => {
  const { base, project, buildBroken } = openProject(t);
  const site = join(base, 'site');
  const { status, stdout, stderr } = buildBroken({ call: 'rmSync', file: 'site.new-' }, site);
  assert.equal(status, 1);
  assert.match(stdout, /^Static copy: /, 'the site itself is ready');
  assert.deepEqual(readSite(site).files, expectedSite(project));
  const [left] = readdirSync(base).filter((name) => name.startsWith('site.new-'));
  assert.ok(stderr.startsWith(`Remove the temporary folder yourself: ${join(base, left)}`), stderr);
});

test('the root of a drive is refused', (t) => {
  // Only with --check: should the protection ever fail, the test must not write to a real drive.
  const { project, build } = openProject(t);
  const { root } = parse(project);
  for (const folder of [root, relative(project, root) || root]) {
    const { status, stderr } = build(folder, '--check');
    assert.equal(status, 1);
    assert.match(stderr, /^The output folder is the root of a drive/);
  }
});

test('links are refused, and nothing is deleted through them', (t) => {
  const { base, project, build } = openProject(t);
  put(base, { 'real/js/app.js': 'x', 'real/index.html': 'x', 'site/js/app.js': 'x', 'treasure/keep.txt': 'x', 'deep/js/app.js': 'x' });
  // A junction needs no special rights in Windows; elsewhere it is a usual link.
  const link = (target, path) => symlinkSync(target, path, 'junction');
  link(join(base, 'real'), join(base, 'alias'));
  link(join(base, 'treasure'), join(base, 'site', 'guide'));
  mkdirSync(join(base, 'deep', 'release', 'old'), { recursive: true });
  link(join(base, 'treasure'), join(base, 'deep', 'release', 'old', 'link'));
  link(join(project, 'src'), join(base, 'to-sources'));
  link(join(base, 'treasure'), join(project, 'dist'));
  const before = snapshot(base);
  const cases = [
    [join(base, 'alias'), /goes through a link/], [join(base, 'alias', 'new'), /goes through a link/],
    [join(base, 'site'), /There is a link in the output folder: .*guide/], [join(base, 'deep'), /There is a link in the output folder: .*link/],
    [join(base, 'to-sources'), /^Inside the project only dist\//], [join(project, 'dist', 'site'), /goes through a link/],
  ];
  for (const [folder, reason] of cases) {
    const { status, stderr } = build(folder);
    assert.equal(status, 1, folder);
    assert.match(stderr, reason, folder);
  }
  assert.deepEqual(snapshot(base), before);
  assert.equal(readFileSync(join(base, 'treasure', 'keep.txt'), 'utf8'), 'x');
});
