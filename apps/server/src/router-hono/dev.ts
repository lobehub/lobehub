import path from 'node:path';
import { fileURLToPath } from 'node:url';

import dotenv from 'dotenv';
import dotenvExpand from 'dotenv-expand';

import { resolveServerRoot } from './serverRoot';

const env = process.env.NODE_ENV || 'development';

// A host app that embeds this repository keeps its env files, public/ and built workers in its own
// root, and points LOBE_SERVER_ROOT there.
const serverRoot = resolveServerRoot(
  process.env,
  fileURLToPath(new URL('../../../../', import.meta.url)),
);
const rootEnvPath = (file: string) => path.join(serverRoot, file);

const shellEnv = Object.entries(process.env).reduce<Record<string, string>>((acc, [key, value]) => {
  if (typeof value === 'string') acc[key] = value;
  return acc;
}, {});
const dotenvEnv: Record<string, string> = {};
const dotenvResult = dotenv.config({
  override: true,
  path: [rootEnvPath('.env'), rootEnvPath(`.env.${env}`), rootEnvPath(`.env.${env}.local`)],
  processEnv: dotenvEnv,
});

if (dotenvResult.parsed) {
  const expanded = dotenvExpand.expand({
    parsed: dotenvResult.parsed,
    processEnv: { ...dotenvEnv, ...shellEnv },
  });

  Object.assign(process.env, expanded.parsed, shellEnv);
}

(process.env as Record<string, string | undefined>).NODE_ENV ||= 'development';

// public/ and the prebuilt workers resolve from the working directory, as in the image.
process.chdir(rootEnvPath(''));

await import('./standalone');
