import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { normalizeAuvArgv, runAuvCommand } from '../../packages/device-control/src/computerUse';
import { createIphoneMirrorRuntime } from '../../packages/device-control/src/iphoneMirror';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

export const resolveLocalAuvBinary = async (): Promise<string> => {
  const candidates = [
    process.env.AUV_BINARY_PATH,
    path.join(repoRoot, 'apps/desktop/node_modules/.bin/auv'),
    path.resolve(repoRoot, '../../lobehub/apps/desktop/node_modules/.bin/auv'),
    path.join(os.homedir(), 'LobeHub/lobehub/apps/desktop/node_modules/.bin/auv'),
  ].filter((item): item is string => Boolean(item));

  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try next candidate
    }
  }

  return 'auv';
};

export const createLocalIphoneMirrorRuntime = () => {
  let cachedBinary: Promise<string> | undefined;
  const getBinary = () => (cachedBinary ??= resolveLocalAuvBinary());

  return createIphoneMirrorRuntime({
    runAuv: async (rawArgv) => {
      const normalized = normalizeAuvArgv({ argv: rawArgv });
      const binary = await getBinary();
      return runAuvCommand({ argv: rawArgv }, normalized, (cliArgv) =>
        execFileAsync(binary, cliArgv, {
          encoding: 'utf8',
          maxBuffer: 8 * 1024 * 1024,
          timeout: 120_000,
          windowsHide: true,
        }),
      );
    },
  });
};
