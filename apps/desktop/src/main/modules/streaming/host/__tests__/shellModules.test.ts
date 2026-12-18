import { describe, expect, it } from 'vitest';

import { SHELL_NODE_MODULES_BANNER, SHELL_NODE_MODULES_ENV } from '../shellModules';

const runBanner = (env: Record<string, string>) => {
  const module = { paths: ['/ota/cores/2.3.10-core.8/node_modules'] };
  new Function('module', 'process', SHELL_NODE_MODULES_BANNER)(module, { env });
  return module.paths;
};

describe('SHELL_NODE_MODULES_BANNER', () => {
  it('looks up the bundle requires in the app shell node_modules first', () => {
    expect(runBanner({ [SHELL_NODE_MODULES_ENV]: '/app.asar/node_modules' })).toEqual([
      '/app.asar/node_modules',
      '/ota/cores/2.3.10-core.8/node_modules',
    ]);
  });

  it('leaves the lookup paths alone when the main process names no shell', () => {
    expect(runBanner({})).toEqual(['/ota/cores/2.3.10-core.8/node_modules']);
  });
});
