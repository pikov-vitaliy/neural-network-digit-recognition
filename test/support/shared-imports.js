import * as nodeModule from 'node:module';

// The browser gets the modules of src/shared under /shared/. Importing this file first gives Node the same address,
// so the tests load the very files that the page loads.
const shared = new URL('../../src/shared/', import.meta.url).href;
const address = (specifier) => (specifier.startsWith('/shared/') ? shared + specifier.slice('/shared/'.length) : specifier);

if (nodeModule.registerHooks) {
  nodeModule.registerHooks({ resolve: (specifier, context, next) => next(address(specifier), context) });
} else {
  // Node 20 has only the older interface.
  nodeModule.register(`data:text/javascript,${encodeURIComponent(`
    const shared = ${JSON.stringify(shared)};
    const address = ${address};
    export const resolve = (specifier, context, next) => next(address(specifier), context);
  `)}`);
}
