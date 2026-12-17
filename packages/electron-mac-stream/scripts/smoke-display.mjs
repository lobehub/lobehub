// Smoke test for main-display capture + encode. Needs Screen Recording (and Accessibility for
// --input) granted to the app running it.
//   node scripts/smoke-display.mjs [--width 3840] [--codec hevc|h264] [--input]
// Captures the main display for a few seconds, forces a keyframe on a possibly idle screen, verifies
// the bitstream with ffprobe and ends with `DISPLAY OK` or `DISPLAY FAIL: <reasons>`. `--input`
// also circles the cursor 30 points around where it is for 3 s (no clicks, no keys), checks that it
// lands where it was sent and puts it back.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const {
  displayPermissions,
  mainDisplay,
  openDisplayInput,
  openDisplayStream,
} = require('../index.js');

const { values: args } = parseArgs({
  options: {
    codec: { type: 'string', default: 'hevc' },
    input: { type: 'boolean', default: false },
    width: { type: 'string', default: '3840' },
  },
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];

const permissions = displayPermissions();
const display = mainDisplay();
console.log('permissions', JSON.stringify(permissions), 'display', JSON.stringify(display));
if (!permissions.screenRecording) {
  console.log('DISPLAY FAIL: Screen Recording is not granted to this process');
  process.exit(1);
}

// Fit the display's aspect ratio into the requested width, even dimensions as encoders need.
const even = (value) => Math.max(2, Math.round(value / 2) * 2);
const width = even(Math.min(Number(args.width), display.pixelWidth));
const height = even((width * display.pixelHeight) / display.pixelWidth);

const outPath = path.join(os.tmpdir(), `lobe-display-smoke-${process.pid}.${args.codec}`);
const out = fs.openSync(outPath, 'w');
const startCode = Buffer.from([0, 0, 0, 1]);
const latencies = [];
const sizes = new Set();
let frames = 0;
let keys = 0;

const stream = openDisplayStream(
  { bitrate: 12_000_000, codec: args.codec, height, width },
  {
    onEvent: (event) => console.log('event', JSON.stringify(event)),
    onFrame: (frame) => {
      frames++;
      if (frame.key) keys++;
      sizes.add(`${frame.width}x${frame.height}`);
      latencies.push((frame.encodedUs - frame.captureUs) / 1000);
      for (const set of frame.paramSets ?? []) fs.writeSync(out, Buffer.concat([startCode, set]));
      for (let offset = 0; offset + 4 <= frame.data.length;) {
        const length = frame.data.readUInt32BE(offset);
        fs.writeSync(
          out,
          Buffer.concat([startCode, frame.data.subarray(offset + 4, offset + 4 + length)]),
        );
        offset += 4 + length;
      }
    },
  },
);

await sleep(1500);
// A still screen produces no frames; a keyframe request must still yield one.
const keysBefore = keys;
stream.requestKeyframe();
await sleep(500);
if (keys === keysBefore)
  failures.push('a keyframe request on the current screen produced no keyframe');

// NSEvent.mouseLocation is bottom-left based; global CG coordinates are top-left based.
const cursor = () => {
  const text = execFileSync(
    'osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      'ObjC.import("AppKit"); const p = $.NSEvent.mouseLocation; p.x + "," + p.y',
    ],
    { encoding: 'utf8' },
  );
  const [x, y] = text.trim().split(',').map(Number);
  return { x, y: display.height - y };
};

let motionFps;
if (args.input) {
  if (!permissions.accessibility) {
    failures.push('--input needs Accessibility');
  } else {
    const input = openDisplayInput();
    const home = cursor();
    const toUnit = (point) => ({
      x: (point.x - display.x) / (display.width - 1),
      y: (point.y - display.y) / (display.height - 1),
    });
    const target = { x: home.x + 30, y: home.y };
    const unitTarget = toUnit(target);
    input.move(unitTarget.x, unitTarget.y);
    await sleep(100);
    const landed = cursor();
    if (Math.hypot(landed.x - target.x, landed.y - target.y) > 2)
      failures.push(`cursor at ${JSON.stringify(landed)}, sent to ${JSON.stringify(target)}`);

    const framesBefore = frames;
    const started = Date.now();
    while (Date.now() - started < 3000) {
      const angle = ((Date.now() - started) / 1000) * Math.PI * 2;
      const point = toUnit({ x: home.x + 30 * Math.cos(angle), y: home.y + 30 * Math.sin(angle) });
      input.move(point.x, point.y);
      await sleep(16);
    }
    motionFps = (frames - framesBefore) / 3;
    const unitHome = toUnit(home);
    input.move(unitHome.x, unitHome.y);
    input.close();
    if (motionFps < 30) failures.push(`${motionFps.toFixed(1)} fps while the cursor moved, < 30`);
  }
}

const stats = stream.stats();
stream.close();
fs.closeSync(out);

const sorted = [...latencies].sort((a, b) => a - b);
const pct = (p) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] : NaN;
console.log(
  `size=${[...sizes].join(',')} frames=${frames} keys=${keys} motionFps=${motionFps?.toFixed(1) ?? '-'} encode p50=${pct(0.5).toFixed(2)} p95=${pct(0.95).toFixed(2)} ms stats=${JSON.stringify(stats)}`,
);

const probe = spawnSync(
  'ffprobe',
  [
    '-v',
    'error',
    '-count_frames',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=codec_name,width,height,nb_read_frames',
    '-of',
    'compact',
    outPath,
  ],
  { encoding: 'utf8' },
);
console.log('ffprobe', (probe.stdout || probe.stderr).trim());
const decoded = Number(/nb_read_frames=(\d+)/.exec(probe.stdout ?? '')?.[1] ?? 0);
fs.rmSync(outPath, { force: true });

if (frames === 0) failures.push('no frames');
if (sizes.size !== 1 || !sizes.has(`${width}x${height}`))
  failures.push(`frame size ${[...sizes].join(',')} instead of ${width}x${height}`);
if (decoded !== frames) failures.push(`ffprobe decoded ${decoded} of ${frames} frames`);
if (!(pct(0.5) < 20)) failures.push(`encode p50 ${pct(0.5).toFixed(2)} ms >= 20`);

console.log(failures.length ? `DISPLAY FAIL: ${failures.join('; ')}` : 'DISPLAY OK');
process.exit(failures.length ? 1 : 0);
