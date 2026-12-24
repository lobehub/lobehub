/** Loads modules of LobeHub for the recorders. */
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const legacy = (root: string) => {
  const url = (file: string) => pathToFileURL(path.resolve(root, file)).href;
  // The package has no CommonJS entry, and tsx loads LobeHub's packages as CommonJS.
  const posixPath = url('packages/tool-runtime/node_modules/path-browserify-esm/index.esm.js');
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === 'path-browserify-esm'
        ? { shortCircuit: true, url: posixPath }
        : next(specifier, context),
  });
  // One module system for everything, so each LobeHub module exists once.
  const require = createRequire(import.meta.url);
  return (file: string) => require(path.resolve(root, file));
};
