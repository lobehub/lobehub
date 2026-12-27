// Smoke test for a foldable Simulator: opens and closes it and follows the display it lights.
//   node scripts/smoke-fold.mjs --udid <booted iPhone Duo udid>
// Ends with `SMOKE OK` or `SMOKE FAIL: <reasons>`.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const { openSimulatorInput, openSimulatorStream } = require('../index.js');

const { values: args } = parseArgs({ options: { udid: { type: 'string' } } });
const { udid } = args;
if (!udid) throw new Error('--udid of a booted foldable Simulator is required');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const developerDir = execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim();

const failures = [];
let panel;
let frame;
let ready = false;
const input = openSimulatorInput(
  { developerDir, udid },
  { onEvent: (event) => (ready ||= event.type === 'hid-ready') },
);
const stream = openSimulatorStream(
  { codec: 'hevc', developerDir, udid },
  {
    onEvent: (event) => {
      if (event.type === 'panel') panel = event;
    },
    onFrame: ({ height, key, width }) => (frame = { height, key: key || frame?.key, width }),
  },
);

for (let waited = 0; !ready && waited < 30_000; waited += 100) await sleep(100);
if (!ready) failures.push('input never became ready');

const fold = async (degrees, expected) => {
  const startedAt = Date.now();
  input.hinge(degrees);
  const upright = () => frame && frame.width > frame.height === expected.open;
  const settled = () => panel?.sideways === expected.open && upright();
  while (!settled() && Date.now() - startedAt < 5000) await sleep(20);
  const took = Date.now() - startedAt;
  await sleep(1000);
  console.info(`hinge ${degrees}: ${JSON.stringify({ frame, panel, took })}`);
  if (panel?.sideways !== expected.open) failures.push(`hinge ${degrees} lit the wrong display`);
  else if (!upright()) failures.push(`hinge ${degrees} delivered no upright picture`);
};

await fold(180, { open: true });
await fold(0, { open: false });
await fold(180, { open: true });
await fold(0, { open: false });

stream.close();
input.close();
console.info(failures.length ? `SMOKE FAIL: ${failures.join('; ')}` : 'SMOKE OK');
process.exit(failures.length ? 1 : 0);
