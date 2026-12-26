import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PROJECT = fileURLToPath(new URL('../../', import.meta.url));

/** A folder of the test itself, removed at the end. Its path is free of links and short names. */
export function temporaryFolder(t) {
  const folder = mkdtempSync(join(realpathSync.native(tmpdir()), 'digit-lab-build-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

export function put(folder, files) {
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), body);
  }
}

/** The parts of the project the build scripts work with, in <base>/project. The scripts may write and delete there. */
export function copyProject(base) {
  const project = join(base, 'project');
  const guides = ['docs/student-guide.md', 'docs/student-guide.ru.md'];
  for (const name of ['package.json', 'public', 'src', 'scripts', ...guides]) {
    cpSync(join(PROJECT, name), join(project, name), { recursive: true });
  }
  return project;
}

/** Puts a stand-in where the project has no such file yet. */
export function fillGaps(folder, names) {
  put(folder, Object.fromEntries(names.filter((name) => !existsSync(join(folder, name))).map((name) => [name, `stand-in for ${name}`])));
}

/** Every file and folder inside with its contents: { 'js/app.js': '…base64…', 'js/': null }. */
export function snapshot(folder) {
  const found = {};
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath ?? entry.path, entry.name);
    const name = path.slice(folder.length + 1).replaceAll('\\', '/');
    if (entry.isDirectory()) found[`${name}/`] = null;
    else found[name] = entry.isFile() ? readFileSync(path).toString('base64') : 'link';
  }
  return found;
}

export const runScript = (project, name, ...args) => run(project, [join(project, 'scripts', name), ...args]);

/** The same with one broken call of node:fs, see break-fs.js. */
export function runBroken(breakage, project, name, ...args) {
  const loader = pathToFileURL(join(PROJECT, 'test', 'support', 'break-fs.js')).href;
  return run(project, ['--import', loader, join(project, 'scripts', name), ...args], { BREAK_FS: JSON.stringify(breakage) });
}

function run(project, args, env = {}) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, args, { cwd: project, env: { ...process.env, ...env }, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  if (error) throw error;
  return { status, stdout, stderr };
}
