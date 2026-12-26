import http from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const NOT_FOUND = new Set(['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'EINVAL']);

const inside = (path, folder) => path === folder || path.startsWith(folder + sep);

function send(response, status, body, headers = {}) {
  response.writeHead(status, headers);
  response.end(body);
}

export function createStaticServer({ publicDir, sharedDir }) {
  const roots = { public: resolve(publicDir), shared: resolve(sharedDir) };
  return http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-cache');
    response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'");
    if (!['GET', 'HEAD'].includes(request.method)) {
      send(response, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
      return;
    }
    let address;
    let pathname;
    try {
      address = new URL(request.url, 'http://localhost');
      pathname = decodeURIComponent(address.pathname);
    } catch {
      send(response, 400, 'Invalid URL');
      return;
    }
    if (pathname.includes('\0')) {
      send(response, 400, 'Invalid path');
      return;
    }
    const isShared = pathname.startsWith('/shared/');
    const root = isShared ? roots.shared : roots.public;
    // "/" and "/ru/" answer with the index page of that folder, as a web host does.
    const requested = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
    const relative = isShared ? requested.slice('/shared/'.length) : requested.slice(1);
    // "./" keeps a name like "a:b" or "/etc" a name inside the folder, not a drive or a path from the disk root.
    const filePath = resolve(root, `./${relative}`);
    if (!inside(filePath, root)) {
      send(response, 403, 'Forbidden');
      return;
    }
    try {
      // A link inside the folder may lead anywhere, so the place on the disk counts and not the name.
      const realFile = await realpath(filePath);
      if (!inside(realFile, await realpath(root))) {
        send(response, 403, 'Forbidden');
        return;
      }
      const body = await readFile(realFile);
      response.writeHead(200, {
        'Content-Type': MIME_TYPES[extname(filePath)] || 'application/octet-stream',
        'Content-Length': body.length,
      });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch (error) {
      // A folder without the final slash: send the browser to the address with it, or relative links break.
      // One slash at the start: "//name/" would lead to another host.
      if (error.code === 'EISDIR') {
        send(response, 301, 'Moved permanently', { Location: `${address.pathname.replace(/^\/+/, '/')}/${address.search}` });
      }
      else if (NOT_FOUND.has(error.code)) send(response, 404, 'File not found');
      else send(response, 500, `Cannot read ${pathname}: ${error.code || error.message}`);
    }
  });
}

export async function listenWithFallback(server, startPort = 4173) {
  if (!Number.isInteger(startPort) || startPort < 0 || startPort > 65535) {
    throw new RangeError('Port must be an integer from 0 to 65535.');
  }
  const attempts = startPort === 0 ? 1 : Math.min(10, 65536 - startPort);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const port = startPort === 0 ? 0 : startPort + attempt;
    try {
      await new Promise((resolveListen, rejectListen) => {
        const cleanup = () => {
          server.off('error', onError);
          server.off('listening', onListening);
        };
        const onError = (error) => {
          cleanup();
          rejectListen(error);
        };
        const onListening = () => {
          cleanup();
          resolveListen();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        try {
          server.listen(port, '127.0.0.1');
        } catch (error) {
          onError(error);
        }
      });
      return server.address().port;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || startPort === 0) throw error;
      if (attempt === attempts - 1) {
        throw new Error(`No free port between ${startPort} and ${startPort + attempts - 1}. Close a server you no longer need, or use --port 0.`, { cause: error });
      }
    }
  }
  throw new Error('No available port');
}
