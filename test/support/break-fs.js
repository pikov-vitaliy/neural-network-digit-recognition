import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

// Loaded before a script of the project: one call of node:fs fails for one file, as with a locked file or a full disk.
// With { damage: true } the call succeeds and the written file is spoiled.
const { call, file, damage } = JSON.parse(process.env.BREAK_FS);
const real = fs[call];
fs[call] = (...values) => {
  const paths = values.filter((value) => typeof value === 'string');
  if (!paths.some((path) => path.replaceAll('\\', '/').includes(file))) return real(...values);
  if (!damage) throw Object.assign(new Error(`EPERM: operation not permitted, ${call} '${paths.join("' -> '")}'`), { code: 'EPERM' });
  real(...values);
  return fs.writeFileSync(paths[1], 'spoiled');
};
syncBuiltinESMExports();
