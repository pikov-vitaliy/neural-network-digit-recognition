import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { parseCliArgs, runCli } from '../src/cli.js';

const program = fileURLToPath(new URL('../bin/digit-lab.js', import.meta.url));
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const defaults = { port: 4173, lang: null, noOpen: false, help: false, version: false };

function captureLog(t) {
  const lines = [];
  t.mock.method(console, 'log', (...values) => { lines.push(values.join(' ')); });
  return () => lines.join('\n');
}

test('CLI defaults to port 4173, no language of its own and an open browser', () => {
  assert.deepEqual(parseCliArgs([]), defaults);
});

test('CLI accepts separate and equals port forms and no-open', () => {
  assert.deepEqual(parseCliArgs(['--port', '5000', '--no-open']), { ...defaults, port: 5000, noOpen: true });
  assert.deepEqual(parseCliArgs(['--port=5001']), { ...defaults, port: 5001 });
  assert.equal(parseCliArgs(['--port', '0', '--no-open']).port, 0);
  assert.equal(parseCliArgs(['--port', '65535']).port, 65535);
});

test('CLI accepts both forms of the language', () => {
  assert.deepEqual(parseCliArgs(['--lang', 'ru']), { ...defaults, lang: 'ru' });
  assert.deepEqual(parseCliArgs(['--lang=ru']), { ...defaults, lang: 'ru' });
  assert.equal(parseCliArgs(['--lang', 'en']).lang, 'en');
  assert.equal(parseCliArgs(['--lang=en']).lang, 'en');
  assert.deepEqual(parseCliArgs(['--lang', 'ru', '--port', '5000']), { ...defaults, lang: 'ru', port: 5000 });
});

test('CLI accepts the conventional npx argument separator', () => {
  assert.deepEqual(parseCliArgs(['--', '--no-open', '--port', '0']), { ...defaults, port: 0, noOpen: true });
});

test('CLI exposes help and version, long and short', () => {
  for (const flag of ['--help', '-h']) assert.deepEqual(parseCliArgs([flag]), { ...defaults, help: true });
  for (const flag of ['--version', '-v']) assert.deepEqual(parseCliArgs([flag]), { ...defaults, version: true });
});

test('CLI rejects invalid ports', () => {
  for (const args of [['--port', 'abc'], ['--port', '-1'], ['--port', '1.5'], ['--port'], ['--port='], ['--port', '--no-open'], ['--port', '65536']]) {
    assert.throws(() => parseCliArgs(args), /^(Type|Range)Error: Port must be .*from 0 to 65535/, args.join(' '));
  }
});

test('CLI rejects a missing or unknown language and names the known ones', () => {
  for (const args of [['--lang'], ['--lang', 'de'], ['--lang='], ['--lang', 'RU'], ['--lang', '--no-open']]) {
    assert.throws(() => parseCliArgs(args), /^TypeError: Unknown language: .*--lang en or --lang ru/, args.join(' '));
  }
  for (const args of [['--lang'], ['--lang=']]) {
    assert.throws(() => parseCliArgs(args), { message: 'Unknown language: (none). Use --lang en or --lang ru' });
  }
});

test('CLI rejects unknown options and names them', () => {
  for (const option of ['--unknown', '--language=ru', '--ports', 'ru']) {
    assert.throws(() => parseCliArgs([option]), { name: 'TypeError', message: `Unknown option: ${option}` });
  }
});

test('--help prints every option in English and starts nothing', async (t) => {
  const printed = captureLog(t);
  assert.equal(await runCli(['--help']), null);
  for (const option of ['--lang en', '--lang ru', '--port N', '--no-open', '--version', '--help']) {
    assert.match(printed(), new RegExp(`^ +${option} `, 'm'), option);
  }
  assert.match(printed(), /^Usage: npx neural-network-digit-recognition \[options\]$/m);
  assert.match(printed(), /without --lang/i, 'what happens without the option is said');
  assert.doesNotMatch(printed(), /default: en/, 'without --lang the choice of the reader decides');
  assert.doesNotMatch(printed(), /[а-яё]/i);
});

test('--version prints the version of the package', async (t) => {
  const printed = captureLog(t);
  assert.equal(await runCli(['--version']), null);
  assert.equal(printed(), version);
});

// Without --lang the page itself remembers what the reader chose last; ?lang=en is how the address says "English" (start.js).
const ADDRESSES = [[[], '/'], [['--lang', 'en'], '/?lang=en'], [['--lang=en'], '/?lang=en'], [['--lang', 'ru'], '/ru/']];

for (const [args, path] of ADDRESSES) {
  test(`the server starts and prints the address with ${path} for "${args.join(' ')}"`, async (t) => {
    const printed = captureLog(t);
    const { server, url } = await runCli(['--no-open', '--port', '0', ...args]);
    t.after(() => server.close());
    assert.equal(url, `http://127.0.0.1:${server.address().port}${path}`);
    assert.ok(printed().split('\n').includes(url), printed());
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), path === '/ru/' ? /<html lang="ru"/ : /<html lang="en"/);
    const response = await fetch(new URL('/shared/neural-network.js', url));
    assert.equal(response.status, 200);
    assert.match(await response.text(), /class DigitNetwork/);
  });
}

test('--lang wins over the language the reader has chosen before, no --lang gives way to it', async (t) => {
  captureLog(t);
  const script = readFileSync(new URL('../public/js/start.js', import.meta.url), 'utf8');
  /** Where start.js sends a reader who comes to this address, null when it lets the page open, and the language the browser remembers then. */
  const visit = (url, chosen) => {
    let target = null;
    let remembered = chosen;
    const { pathname, search, hash } = new URL(url);
    runInNewContext(script, {
      URLSearchParams,
      document: { documentElement: { lang: pathname.startsWith('/ru/') ? 'ru' : 'en', dataset: {}, classList: { add() {} } } },
      localStorage: {
        getItem: (key) => (key === 'digit-lab-language' ? remembered : null),
        setItem: (key, value) => { if (key === 'digit-lab-language') remembered = value; },
      },
      location: { pathname, search, hash, replace: (address) => { target = address; } },
      addEventListener() {},
    });
    return [target, remembered];
  };
  const cases = [[[], 'ru', '/ru/'], [[], null, null], [['--lang', 'en'], 'ru', null], [['--lang', 'en'], null, null], [['--lang', 'ru'], 'en', null]];
  for (const [args, chosen, target] of cases) {
    const { server, url } = await runCli(['--no-open', '--port', '0', ...args]);
    t.after(() => server.close());
    const name = `"${args.join(' ')}" after ${chosen}`;
    const [sent, remembered] = visit(url, chosen);
    assert.equal(sent, target, name);
    assert.equal(remembered, args[1] === 'en' ? 'en' : chosen, name);
    // The links of the page have no ?lang=en, and the reader must not find the guide in the other language.
    if (args[1] === 'en') assert.deepEqual(visit(new URL('/guide.html', url), remembered), [null, 'en'], name);
  }
  // Only the parameter itself is a choice.
  for (const [search, choice] of [['?lang=en&x=1', 'en'], ['?x=1&lang=en', 'en'], ['?back=/?lang=en', 'ru'], ['?lang=en-other', 'ru'], ['?lang=EN', 'ru'], ['?slang=en', 'ru'], ['?lang=ru', 'ru']]) {
    assert.deepEqual(visit(`http://127.0.0.1/${search}`, 'ru'), choice === 'en' ? [null, 'en'] : ['/ru/', 'ru'], search);
  }
});

const run = (...args) => spawnSync(process.execPath, [program, ...args], { cwd: tmpdir(), encoding: 'utf8', timeout: 30_000, windowsHide: true });

test('the program reports a wrong option in one line and exits with code 1', () => {
  const { status, stdout, stderr } = run('--no-open', '--port', 'abc');
  assert.equal(status, 1);
  assert.equal(stderr.trim(), 'Cannot start the lab: Port must be an integer from 0 to 65535');
  assert.equal(stdout, '');
});

test('the program prints its version from any folder and exits with code 0', () => {
  const { status, stdout, stderr } = run('--version');
  assert.equal(status, 0, stderr);
  assert.equal(stdout.trim(), version);
});

/**
 * Runs the program where no other program can be found: the attempt to open a browser fails and names its address.
 * Resolves, once `until` has appeared in the output, with a function that returns the output so far.
 */
async function runWithoutBrowser(t, until, args, extra = {}) {
  const empty = mkdtempSync(join(tmpdir(), 'digit-lab-cli-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !['PATH', 'CI'].includes(name.toUpperCase())));
  const child = spawn(process.execPath, [program, '--port', '0', ...args], { cwd: empty, env: { ...env, PATH: empty, ...extra }, windowsHide: true });
  const closed = new Promise((resolve) => { child.on('close', resolve); });
  t.after(async () => {
    child.kill();
    await closed;
    rmSync(empty, { recursive: true, force: true });
  });
  let output = '';
  child.stderr.on('data', (chunk) => { output += chunk; });
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (until.test(output)) resolve(() => output);
    });
    closed.then(() => reject(new Error(`the program ended: ${output}`)));
    setTimeout(() => reject(new Error(`no ${until} in: ${output}`)), 20_000).unref();
  });
}

const FAILED = 'The browser did not open. Open this address yourself:';

for (const [args, path] of ADDRESSES) {
  test(`the browser is sent to ${path} for "${args.join(' ')}"; if it cannot open, the address is printed`, async (t) => {
    const output = (await runWithoutBrowser(t, /yourself: \S+\s/, args))();
    const [, url] = /yourself: (\S+)/.exec(output);
    const { origin, port } = new URL(url);
    assert.deepEqual([url, origin], [`${origin}${path}`, `http://127.0.0.1:${port}`]);
    assert.ok(output.split(/\r?\n/).includes(url), 'it is the address of this server');
    assert.equal(output.split(FAILED).length, 2, 'said once');
  });
}

test('with --no-open or in CI no browser is opened', async (t) => {
  for (const [args, extra] of [[['--no-open'], {}], [[], { CI: 'true' }]]) {
    const read = await runWithoutBrowser(t, /Press Ctrl\+C/, args, extra);
    const url = /http:\S+/.exec(read())[0];
    // The attempt would fail at once; two answers of the server give it time to be reported.
    for (let count = 0; count < 2; count += 1) await (await fetch(new URL('/shared/classes.js', url))).text();
    assert.ok(!read().includes(FAILED), read());
  }
});
