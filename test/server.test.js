import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { EventEmitter, once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStaticServer, listenWithFallback } from '../src/server.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const sharedDir = fileURLToPath(new URL('../src/shared/', import.meta.url));

const ENGLISH = '<!doctype html><html lang="en"><p>English page';
const RUSSIAN = '<!doctype html><html lang="ru"><p>Русская страница';

/** A small site of its own: the real pages may change without touching these tests. */
function temporarySite(t, files = {}) {
  const base = mkdtempSync(join(tmpdir(), 'digit-lab-server-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const site = { base, publicDir: join(base, 'public'), sharedDir: join(base, 'shared') };
  mkdirSync(join(site.publicDir, 'ru'), { recursive: true });
  mkdirSync(site.sharedDir);
  writeFileSync(join(site.publicDir, 'index.html'), ENGLISH);
  writeFileSync(join(site.publicDir, 'ru', 'index.html'), RUSSIAN);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(site.publicDir, name), body);
  return site;
}

async function start(t, folders = { publicDir, sharedDir }) {
  const server = createStaticServer(folders);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return server.address().port;
}

/** Sends the path exactly as written; fetch would normalize it first and follow redirects. */
async function request(port, path, method = 'GET') {
  const outgoing = http.request({ host: '127.0.0.1', port, path, method, agent: false });
  outgoing.end();
  const [response] = await once(outgoing, 'response');
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  return { status: response.statusCode, headers: response.headers, body, text: body.toString('utf8') };
}

const staysHere = (location) => location === undefined || new URL(location, 'http://lab.example/').host === 'lab.example';

test('the project files are served: shared modules, the sample list and the font', async (t) => {
  const port = await start(t);

  const module = await request(port, '/shared/neural-network.js');
  assert.equal(module.status, 200);
  assert.equal(module.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.match(module.text, /class DigitNetwork/);

  const manifest = await request(port, '/samples/manifest.json');
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(JSON.parse(manifest.text).samples.length, 100);

  const font = await request(port, '/fonts/golos-text.woff2');
  assert.equal(font.status, 200);
  assert.equal(font.headers['content-type'], 'font/woff2');
  assert.equal(font.body.subarray(0, 4).toString('latin1'), 'wOF2');
});

test('"/" and "/ru/" return the index page of their folder, with or without a query', async (t) => {
  const port = await start(t, temporarySite(t));
  for (const [path, page] of [['/', ENGLISH], ['/?lang=en', ENGLISH], ['/index.html?v=2', ENGLISH], ['/ru/', RUSSIAN], ['/ru/?from=en', RUSSIAN]]) {
    const response = await request(port, path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8', path);
    assert.equal(response.text, page, path);
  }
});

test('a folder without the final slash redirects to the address with it', async (t) => {
  const site = temporarySite(t);
  mkdirSync(join(site.publicDir, 'Two words'));
  const port = await start(t, site);
  for (const [path, location] of [['/ru', '/ru/'], ['/Two%20words', '/Two%20words/']]) {
    const response = await request(port, path);
    assert.equal(response.status, 301, path);
    assert.equal(response.headers.location, location);
  }
  const withQuery = await request(port, '/ru?lang=en');
  assert.equal(withQuery.status, 301);
  assert.equal(withQuery.headers.location, '/ru/?lang=en');
  assert.equal((await request(port, '/Two%20words/')).status, 404, 'a folder without an index page');
});

test('each file type has its Content-Type and the bytes arrive unchanged', async (t) => {
  const types = {
    'a.html': 'text/html; charset=utf-8',
    'a.css': 'text/css; charset=utf-8',
    'a.js': 'text/javascript; charset=utf-8',
    'a.json': 'application/json; charset=utf-8',
    'a.png': 'image/png',
    'a.jpg': 'image/jpeg',
    'a.webp': 'image/webp',
    'a.svg': 'image/svg+xml',
    'a.ico': 'image/x-icon',
    'a.woff2': 'font/woff2',
    'a.txt': 'text/plain; charset=utf-8',
    'a.other': 'application/octet-stream',
  };
  const bytes = Buffer.from([0, 255, 13, 10, 128]);
  const port = await start(t, temporarySite(t, Object.fromEntries(Object.keys(types).map((name) => [name, bytes]))));
  for (const [name, type] of Object.entries(types)) {
    const response = await request(port, `/${name}`);
    assert.equal(response.status, 200, name);
    assert.equal(response.headers['content-type'], type, name);
    assert.equal(response.headers['content-length'], '5', name);
    assert.deepEqual(response.body, bytes, name);
  }
});

test('every answer carries the protective headers', async (t) => {
  const port = await start(t, temporarySite(t));
  for (const path of ['/', '/missing.txt']) {
    const { headers } = await request(port, path);
    assert.equal(headers['x-content-type-options'], 'nosniff', path);
    assert.equal(headers['cache-control'], 'no-cache', path);
    const policy = headers['content-security-policy'].split(';').map((part) => part.trim()).sort();
    // The policy of 1.1.0: the pages need the inline theme script and pictures from a file, and nothing from other hosts.
    assert.deepEqual(policy, ["base-uri 'none'", "connect-src 'self'", "default-src 'self'", "img-src 'self' data: blob:", "script-src 'self' 'unsafe-inline'", "style-src 'self'"], path);
  }
});

test('HEAD answers like GET but without a body, also for folders', async (t) => {
  const port = await start(t, temporarySite(t));
  for (const [path, status] of [['/', 200], ['/ru/', 200], ['/ru', 301], ['/missing.txt', 404]]) {
    const response = await request(port, path, 'HEAD');
    assert.equal(response.status, status, path);
    assert.equal(response.body.length, 0, path);
  }
  const page = await request(port, '/ru/', 'HEAD');
  assert.equal(page.headers['content-length'], String(Buffer.byteLength(RUSSIAN)));
  assert.equal((await request(port, '/ru', 'HEAD')).headers.location, '/ru/');
});

test('methods other than GET and HEAD are refused', async (t) => {
  const port = await start(t, temporarySite(t));
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const response = await request(port, '/', method);
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.allow, 'GET, HEAD', method);
  }
});

test('only the folder /shared/ leads to the shared modules', async (t) => {
  const site = temporarySite(t, { 'shared-note.txt': 'public note' });
  writeFileSync(join(site.sharedDir, 'module.js'), 'shared module');
  const port = await start(t, site);
  assert.equal((await request(port, '/shared-note.txt')).text, 'public note');
  assert.equal((await request(port, '/shared/module.js')).text, 'shared module');
});

test('an address without a file is 404, not a server error', async (t) => {
  const port = await start(t, temporarySite(t, { 'file.txt': 'text' }));
  assert.equal((await request(port, '/file.txt')).status, 200);
  for (const path of ['/missing.txt', '/missing/', '/file.txt/', `/${'x'.repeat(5000)}`, '/name:stream']) {
    const response = await request(port, path);
    assert.equal(response.status, 404, path.slice(0, 40));
    assert.equal(response.text, 'File not found');
  }
});

test('a one-letter name before a colon is a missing file, not a drive', async (t) => {
  const port = await start(t, temporarySite(t));
  assert.equal((await request(port, '/a:b')).status, 404);
});

test('traversal cannot leave the public and shared folders', async (t) => {
  const site = temporarySite(t);
  writeFileSync(join(site.base, 'secret.txt'), 'secret');
  mkdirSync(join(site.base, 'public-old'));
  writeFileSync(join(site.base, 'public-old', 'secret.txt'), 'secret');
  const port = await start(t, site);
  const paths = ['/../secret.txt', '/%2e%2e/secret.txt', '/%2e%2e%2fsecret.txt', '/..%2fpublic-old%2fsecret.txt',
    '/shared/%2e%2e%2fsecret.txt', '/shared/../../secret.txt', '/..%5csecret.txt', '/ru/..%2f..%2fsecret.txt'];
  for (const path of paths) {
    const response = await request(port, path);
    assert.ok([403, 404].includes(response.status), `${path}: ${response.status}`);
    assert.doesNotMatch(response.text, /secret$/, path);
  }
  assert.equal((await request(port, '/..%2fsecret.txt')).status, 403);
  assert.equal((await request(port, '/ru/..%2findex.html')).text, ENGLISH, 'dots inside the folder are harmless');
});

test('a link inside the folders does not lead out of them', async (t) => {
  const site = temporarySite(t, { 'plain.txt': 'plain' });
  const outside = join(site.base, 'outside');
  const hidden = join(site.publicDir, 'ru', 'inner');
  for (const folder of [join(outside, 'deep'), hidden, join(site.base, 'public-old')]) mkdirSync(folder, { recursive: true });
  for (const path of [join(outside, 'secret.txt'), join(outside, 'index.html'), join(outside, 'deep', 'secret.txt'), join(site.base, 'public-old', 'secret.txt')]) writeFileSync(path, 'secret');
  writeFileSync(join(hidden, 'note.txt'), 'inner note');
  // A junction needs no special rights in Windows; elsewhere it is a usual link.
  const links = [
    [outside, join(site.publicDir, 'out')], [outside, join(site.sharedDir, 'out')], [join(site.base, 'public-old'), join(site.publicDir, 'old')],
    // From one root into the other: /shared/ alone gives the shared modules.
    [site.sharedDir, join(site.publicDir, 'modules')], [hidden, join(site.publicDir, 'short')],
  ];
  for (const [target, path] of links) symlinkSync(target, path, 'junction');
  writeFileSync(join(site.sharedDir, 'module.js'), 'secret');
  const port = await start(t, site);
  for (const path of ['/out/secret.txt', '/out/deep/secret.txt', '/out/', '/out', '/out/deep', '/shared/out/secret.txt', '/old/secret.txt', '/modules/module.js']) {
    const response = await request(port, path);
    assert.deepEqual([response.status, response.text], [403, 'Forbidden'], path);
    assert.equal(response.headers.location, undefined, path);
  }
  assert.equal((await request(port, '/out/missing.txt')).status, 404);
  assert.equal((await request(port, '/short/note.txt')).text, 'inner note', 'a link that stays inside is harmless');
  assert.equal((await request(port, '/plain.txt')).text, 'plain');
});

test('a link to one file outside is refused', async (t) => {
  const site = temporarySite(t);
  const secret = join(site.base, 'secret.txt');
  writeFileSync(secret, 'secret');
  try {
    symlinkSync(secret, join(site.publicDir, 'link.txt'), 'file');
  } catch (error) {
    // Windows gives links to files to administrators and in developer mode only.
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.skip('Windows does not let this user make a link to a file; the test above checks the same with a junction');
    return;
  }
  const response = await request(await start(t, site), '/link.txt');
  assert.deepEqual([response.status, response.text], [403, 'Forbidden']);
});

test('the site itself may be reached through a link', async (t) => {
  // This is how "npm link" puts the package in place.
  const site = temporarySite(t);
  const alias = join(site.base, 'alias');
  symlinkSync(site.publicDir, alias, 'junction');
  const port = await start(t, { ...site, publicDir: alias });
  assert.equal((await request(port, '/')).text, ENGLISH);
  assert.equal((await request(port, '/ru')).headers.location, '/ru/');
});

test('an address with a foreign host never redirects to it', async (t) => {
  const port = await start(t, temporarySite(t));
  for (const path of ['/.//evil.example', '/.//evil.example/', '//evil.example/x', '//evil.example/ru', '/%2f%2fevil.example', '/%2fevil.example', '/\\evil.example', '/\\evil.example/ru', '/.//ru', '/ru/..//evil.example']) {
    const { status, headers } = await request(port, path);
    assert.ok(staysHere(headers.location), `${path}: ${status}, Location ${headers.location}`);
    assert.ok(status < 500, `${path}: ${status}`);
  }
});

test('the full path of a folder on disk after "/./" does not redirect to another host', async (t) => {
  const site = temporarySite(t);
  const port = await start(t, site);
  const folder = join(site.publicDir, 'ru');
  const withoutDrive = `/${folder.slice(parse(folder).root.length).replaceAll('\\', '/')}`;
  const { status, headers } = await request(port, `/./${encodeURI(withoutDrive)}`);
  assert.ok(staysHere(headers.location), `${status}, Location ${headers.location}`);
});

test('a null byte and broken encoding are 400', async (t) => {
  const port = await start(t, temporarySite(t));
  for (const path of ['/index.html%00', '/%00', '/shared/%00.js', '/%', '/%zz', '/%ff', '/%c3%28']) {
    assert.equal((await request(port, path)).status, 400, path);
  }
  assert.equal((await request(port, '/%69ndex.html')).status, 200, 'correct encoding is accepted');
});

test('a read failure is 500 with the path and the code', async (t) => {
  const site = temporarySite(t);
  const loop = join(site.publicDir, 'loop');
  // A link to itself cannot be read on any system; a junction needs no special rights on Windows.
  symlinkSync(loop, loop, 'junction');
  const { code } = await readFile(join(loop, 'file.txt')).then(() => assert.fail('the loop was read'), (error) => error);
  const response = await request(await start(t, site), '/loop/file.txt');
  assert.equal(response.status, 500);
  assert.equal(response.text, `Cannot read /loop/file.txt: ${code}`);
});

const close = (server) => new Promise((resolve) => { server.close(resolve); });

/**
 * Occupies `count` neighbouring ports; the one after them is free. Another program may hold a neighbour, so it retries.
 * The ports are below those the system gives out by itself (from 32768 in Linux, from 49152 in Windows and macOS).
 */
async function occupyRange(t, count) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const servers = [];
    const first = 20000 + Math.floor(Math.random() * 12000);
    try {
      for (let offset = 0; offset <= count; offset += 1) {
        const server = net.createServer();
        server.listen(first + offset, '127.0.0.1');
        await once(server, 'listening');
        servers.push(server);
      }
      await close(servers.pop());
      t.after(() => Promise.all(servers.map(close)));
      return first;
    } catch (error) {
      await Promise.all(servers.map(close));
      if (!['EADDRINUSE', 'EACCES', 'ERR_SOCKET_BAD_PORT'].includes(error.code)) throw error;
    }
  }
  throw new Error(`No ${count + 1} neighbouring free ports in 50 attempts`);
}

/**
 * Starts the server at the first of `count` busy ports; the one after them has to be taken. The system may give that port
 * to another program a moment earlier. Then the server did ask for it and was refused, and the attempt says nothing
 * about our code: it is made again on other ports. A server that never asked for the port is not forgiven.
 */
async function startAfterBusyPorts(t, count, folders) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const first = await occupyRange(t, count);
    const server = createStaticServer(folders);
    const asked = [];
    const { listen } = server;
    server.listen = (port, ...rest) => {
      asked.push(port);
      return listen.call(server, port, ...rest);
    };
    let port = null;
    let failure = null;
    try {
      port = await listenWithFallback(server, first);
      t.after(() => server.close());
    } catch (error) {
      failure = error;
    }
    if (port !== first + count && asked.includes(first + count)) continue;
    if (failure) throw failure;
    return { first, server, port, asked };
  }
  throw new Error('The port after the busy ones was refused 20 times');
}

test('port 0 lets the system choose a free port', async (t) => {
  const server = createStaticServer(temporarySite(t));
  t.after(() => server.close());
  const port = await listenWithFallback(server, 0);
  assert.ok(port > 0);
  assert.equal(server.address().address, '127.0.0.1', 'only this computer can connect');
  assert.equal((await request(port, '/')).status, 200);
});

test('a busy port falls back to the next available port', async (t) => {
  const { first, port, asked } = await startAfterBusyPorts(t, 1, temporarySite(t));
  assert.equal(port, first + 1);
  assert.deepEqual(asked, [first, first + 1]);
  assert.equal((await request(first + 1, '/')).text, ENGLISH);
});

test('nine busy ports fall back without accumulating listeners', async (t) => {
  const { first, server, port, asked } = await startAfterBusyPorts(t, 9, { publicDir, sharedDir });
  assert.equal(port, first + 9);
  assert.deepEqual(asked, Array.from({ length: 10 }, (_, offset) => first + offset));
  assert.equal(server.listenerCount('listening'), 1, 'only the own handler of Node HTTP stays');
  assert.equal(server.listenerCount('error'), 0);
});

test('ten busy ports produce a clear error and no listener leak', async (t) => {
  const first = await occupyRange(t, 10);
  const server = createStaticServer({ publicDir, sharedDir });
  t.after(() => server.close());
  await assert.rejects(listenWithFallback(server, first), {
    message: `No free port between ${first} and ${first + 9}. Close a server you no longer need, or use --port 0.`,
  });
  assert.equal(server.listenerCount('listening'), 1, 'only the own handler of Node HTTP stays');
  assert.equal(server.listenerCount('error'), 0);
  assert.equal(server.listening, false);
});

test('fallback at the last TCP port never attempts an invalid port', async () => {
  const server = new EventEmitter();
  const ports = [];
  server.listen = (port) => {
    ports.push(port);
    queueMicrotask(() => server.emit('error', Object.assign(new Error('busy'), { code: 'EADDRINUSE' })));
  };
  await assert.rejects(listenWithFallback(server, 65535), {
    message: 'No free port between 65535 and 65535. Close a server you no longer need, or use --port 0.',
  });
  assert.deepEqual(ports, [65535]);
  assert.equal(server.listenerCount('listening'), 0);
  assert.equal(server.listenerCount('error'), 0);
});

test('synchronous listen failures remove temporary handlers', async () => {
  const server = new EventEmitter();
  server.listen = () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
  await assert.rejects(listenWithFallback(server, 4173), { code: 'EACCES' });
  assert.equal(server.listenerCount('listening'), 0);
  assert.equal(server.listenerCount('error'), 0);
});

test('invalid starting ports fail before touching the server', async () => {
  const server = new EventEmitter();
  server.listen = () => assert.fail('listen must not run for an invalid port');
  for (const port of [-1, 65536, 1.5, NaN, Infinity, '4173']) {
    await assert.rejects(listenWithFallback(server, port), { name: 'RangeError', message: 'Port must be an integer from 0 to 65535.' });
  }
  assert.equal(server.eventNames().length, 0);
});
