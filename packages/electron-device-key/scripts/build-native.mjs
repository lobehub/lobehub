import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// Linux servers and containers install this workspace too, and have no use for the addon; packaging
// runs `build:native`. Without the addon the device key falls back to a file.
if (process.platform === 'linux' && process.argv.includes('--install')) {
  console.info('[electron-device-key] skipped on install; run `build:native` to use the keyring');
  process.exit(0);
}

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const nodeGyp = require.resolve('node-gyp/bin/node-gyp.js');

const { stdout, stderr } = await execFileAsync(process.execPath, [nodeGyp, 'rebuild'], {
  cwd: packageRoot,
  maxBuffer: 16 * 1024 * 1024,
});
if (stdout) console.info(stdout);
if (stderr) console.info(stderr);
console.info('[electron-device-key] native build completed');
