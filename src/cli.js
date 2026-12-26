import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createStaticServer, listenWithFallback } from './server.js';

/** "/" alone leaves the language to the page, which remembers the choice of the reader (public/js/start.js). */
const ADDRESSES = { en: '/?lang=en', ru: '/ru/' };
export const LANGUAGES = Object.keys(ADDRESSES);

const HELP = `Digit, layer by layer: a lab that shows how a neural network reads a digit and how it learns.

Usage: npx neural-network-digit-recognition [options]

  --lang en   open the English page
  --lang ru   open the Russian page
              Without --lang the page opens in the language you last chose there, or in English the first time.
  --port N    first port to try (default: 4173; 0 lets the system choose a free one)
  --no-open   start the server without opening a browser
  --version   print the version
  --help      print this help`;

export function parseCliArgs(argv) {
  const options = { port: 4173, lang: null, noOpen: false, help: false, version: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--') continue;
    if (argument === '--no-open') options.noOpen = true;
    else if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument === '--version' || argument === '-v') options.version = true;
    else if (argument === '--port' || argument.startsWith('--port=')) {
      const value = argument === '--port' ? argv[++index] : argument.slice('--port='.length);
      if (!/^\d+$/.test(value || '')) throw new TypeError('Port must be an integer from 0 to 65535');
      options.port = Number(value);
      if (options.port > 65535) throw new RangeError('Port must be from 0 to 65535');
    } else if (argument === '--lang' || argument.startsWith('--lang=')) {
      const value = argument === '--lang' ? argv[++index] : argument.slice('--lang='.length);
      if (!LANGUAGES.includes(value)) throw new TypeError(`Unknown language: ${value || '(none)'}. Use --lang ${LANGUAGES.join(' or --lang ')}`);
      options.lang = value;
    } else throw new TypeError(`Unknown option: ${argument}`);
  }
  return options;
}

export function openBrowser(url) {
  const [command, args] = process.platform === 'win32'
    ? ['cmd.exe', ['/c', 'start', '', url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : ['xdg-open', [url]];
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  let reported = false;
  const reportFailure = () => {
    if (reported) return;
    reported = true;
    console.log(`The browser did not open. Open this address yourself: ${url}`);
  };
  child.on('error', reportFailure);
  child.on('exit', (code) => { if (code !== 0) reportFailure(); });
  child.unref();
}

export async function runCli(argv = process.argv.slice(2)) {
  const options = parseCliArgs(argv);
  if (options.help) {
    console.log(HELP);
    return null;
  }
  if (options.version) {
    const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(packageJson.version);
    return null;
  }
  const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
  const sharedDir = fileURLToPath(new URL('./shared/', import.meta.url));
  const server = createStaticServer({ publicDir, sharedDir });
  const port = await listenWithFallback(server, options.port);
  const url = `http://127.0.0.1:${port}${ADDRESSES[options.lang] ?? '/'}`;
  console.log('\nDigit, layer by layer is running:');
  console.log(url);
  console.log('Press Ctrl+C to stop.\n');
  if (!options.noOpen && !process.env.CI) openBrowser(url);
  return { server, url };
}
