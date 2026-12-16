// Smoke test for the Simulator capture + encode path. Needs Xcode and an iOS Simulator runtime.
//   node scripts/smoke-sim.mjs --boot-temp [--seconds 20] [--codec h264|hevc] [--normal-rate]
//   node scripts/smoke-sim.mjs --udid <booted udid>
// Prints per-second frame counts, encode latency percentiles, verifies the bitstream with ffprobe
// and ends with `SMOKE OK` or `SMOKE FAIL: <reasons>`.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const { openSimulatorStream } = require('../index.js');

const { values: args } = parseArgs({
  options: {
    'boot-temp': { type: 'boolean', default: false },
    'codec': { type: 'string', default: 'h264' },
    'normal-rate': { type: 'boolean', default: false },
    'seconds': { type: 'string', default: '20' },
    'udid': { type: 'string' },
  },
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const simctl = (...argv) => execFileSync('xcrun', ['simctl', ...argv], { encoding: 'utf8' }).trim();
const developerDir = execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim();

const PAGES = {
  '/anim.html': `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;overflow:hidden}canvas{position:fixed;inset:0}</style><canvas id=c></canvas>
<script>const c=document.getElementById('c'),x=c.getContext('2d');function f(t){c.width=innerWidth*devicePixelRatio;
c.height=innerHeight*devicePixelRatio;const g=x.createLinearGradient(0,0,c.width,c.height);
g.addColorStop(0,'hsl('+t/10%360+',80%,50%)');g.addColorStop(1,'hsl('+(t/10+180)%360+',80%,50%)');x.fillStyle=g;
x.fillRect(0,0,c.width,c.height);x.fillStyle='#fff';x.font=18*devicePixelRatio+'px -apple-system';
for(let i=0;i<40;i++)x.fillText('scrolling text line '+i,20,(i*60*devicePixelRatio+t/3)%c.height);
requestAnimationFrame(f)}requestAnimationFrame(f)</script>`,
  '/static.html': `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font:600 28px -apple-system;padding:80px 16px">static page</body>`,
};

const server = http.createServer((req, res) => {
  const page = PAGES[req.url];
  res.writeHead(page ? 200 : 404, { 'content-type': 'text/html' });
  res.end(page ?? '');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

let udid = args.udid;
let tempUdid;
if (args['boot-temp']) {
  const runtimes = JSON.parse(simctl('list', 'runtimes', '-j')).runtimes.filter(
    (runtime) => runtime.isAvailable && runtime.platform === 'iOS',
  );
  const runtime = runtimes.at(-1);
  const deviceType = runtime.supportedDeviceTypes.findLast(
    (type) => type.productFamily === 'iPhone',
  );
  tempUdid = simctl(
    'create',
    `lobe-stream-smoke-${process.pid}`,
    deviceType.identifier,
    runtime.identifier,
  );
  udid = tempUdid;
  const started = Date.now();
  simctl('boot', udid);
  spawnSync('xcrun', ['simctl', 'bootstatus', udid, '-b'], { stdio: 'ignore' });
  console.log(
    `booted ${deviceType.name} ${runtime.name} ${udid} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
}
if (!udid) throw new Error('pass --udid <booted udid> or --boot-temp');

const failures = [];
const seconds = Number(args.seconds);
const outPath = path.join(os.tmpdir(), `lobe-stream-smoke-${process.pid}.${args.codec}`);
const out = fs.openSync(outPath, 'w');
const startCode = Buffer.from([0, 0, 0, 1]);
const latencies = [];
let window = { frames: 0, keys: 0, bytes: 0 };
const perSecond = [];
let firstSurface;

const writeAnnexB = (frame) => {
  for (const set of frame.paramSets ?? []) fs.writeSync(out, Buffer.concat([startCode, set]));
  for (let offset = 0; offset + 4 <= frame.data.length;) {
    const length = frame.data.readUInt32BE(offset);
    fs.writeSync(
      out,
      Buffer.concat([startCode, frame.data.subarray(offset + 4, offset + 4 + length)]),
    );
    offset += 4 + length;
  }
};

simctl('openurl', udid, `${base}/static.html`);
await sleep(3000);

const stream = openSimulatorStream(
  { bitrate: 8_000_000, codec: args.codec, developerDir, lowLatency: !args['normal-rate'], udid },
  {
    onEvent: (event) => {
      firstSurface ??= event;
      console.log('event', JSON.stringify(event));
    },
    onFrame: (frame) => {
      latencies.push((frame.encodedUs - frame.captureUs) / 1000);
      window.frames++;
      window.bytes += frame.data.length;
      if (frame.key) window.keys++;
      writeAnnexB(frame);
    },
  },
);

// Phases: idle 0-3s, animation 3-(seconds-6)s, static page after that (last 3s must be idle).
const animStart = 3;
const animEnd = seconds - 6;
console.log('t  frames keys kbps');
for (let t = 1; t <= seconds; t++) {
  if (t === animStart + 1) simctl('openurl', udid, `${base}/anim.html`);
  if (t === animEnd + 1) simctl('openurl', udid, `${base}/static.html`);
  await sleep(1000);
  perSecond.push(window);
  console.log(
    `${String(t).padEnd(2)} ${String(window.frames).padStart(6)} ${String(window.keys).padStart(4)} ${String(Math.round((window.bytes * 8) / 1000)).padStart(5)}`,
  );
  window = { frames: 0, keys: 0, bytes: 0 };
}
const stats = stream.stats();
stream.close();
fs.closeSync(out);
server.close();

const sorted = [...latencies].sort((a, b) => a - b);
const pct = (p) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] : NaN;
const animSeconds = perSecond.slice(animStart + 2, animEnd);
const animFps = animSeconds.reduce((sum, s) => sum + s.frames, 0) / Math.max(1, animSeconds.length);
const idleFrames = perSecond.slice(-3).reduce((sum, s) => sum + s.frames, 0);
console.log(
  `surface=${firstSurface?.width}x${firstSurface?.height} frames=${latencies.length} animFps=${animFps.toFixed(1)} idleFramesLast3s=${idleFrames} encode p50=${pct(0.5).toFixed(2)} p95=${pct(0.95).toFixed(2)} p99=${pct(0.99).toFixed(2)} ms dropped=${JSON.stringify(stats)}`,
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

if (!firstSurface) failures.push('no surface event');
if (animFps < 50) failures.push(`animation fps ${animFps.toFixed(1)} < 50`);
if (idleFrames !== 0) failures.push(`${idleFrames} frames while idle`);
if (!(pct(0.5) < 15)) failures.push(`encode p50 ${pct(0.5).toFixed(2)} ms >= 15`);
if (decoded !== latencies.length)
  failures.push(`ffprobe decoded ${decoded} of ${latencies.length} frames`);

if (tempUdid) {
  spawnSync('xcrun', ['simctl', 'shutdown', tempUdid], { stdio: 'ignore' });
  spawnSync('xcrun', ['simctl', 'delete', tempUdid], { stdio: 'ignore' });
}
fs.rmSync(outPath, { force: true });
console.log(failures.length ? `SMOKE FAIL: ${failures.join('; ')}` : 'SMOKE OK');
process.exit(failures.length ? 1 : 0);
