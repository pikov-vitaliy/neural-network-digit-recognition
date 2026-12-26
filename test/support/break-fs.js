import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

// Loaded before a script of the project: one call of node:fs fails for one file, as with a locked file or a full disk.
// With { damage: true } the call succeeds and the written file is spoiled. With { after: 1 } the first call for the file is let through.
const { call, file, damage, after = 0 } = JSON.parse(process.env.BREAK_FS);
const real = fs[call];
let seen = 0;
fs[call] = (...values) => {
  const paths = values.filter((value) => typeof value === 'string');
  if (!paths.some((path) => path.replaceAll('\\', '/').includes(file))) return real(...values);
  seen += 1;
  if (seen <= after) return real(...values);
  if (!damage) throw Object.assign(new Error(`EPERM: operation not permitted, ${call} '${paths.join("' -> '")}'`), { code: 'EPERM' });
  real(...values);
  return fs.writeFileSync(paths[1], 'spoiled');
};
syncBuiltinESMExports();
