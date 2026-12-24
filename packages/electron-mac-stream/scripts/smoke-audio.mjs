// Smoke test for audio capture + Opus encoding, with real music (never a test tone).
//   node scripts/smoke-audio.mjs --source display --music <file> [--seconds 8]
//     plays the file on this Mac with afplay and captures it through ScreenCaptureKit
//   node scripts/smoke-audio.mjs --source simulator --music <file> --boot-temp [--seconds 8]
//     plays the file in Safari inside a throwaway Simulator and captures it with a process tap
// The music is audible on this Mac. Packets are written to an Ogg Opus file that ffmpeg decodes and
// measures; ends with `AUDIO OK` or `AUDIO FAIL: <reasons>`.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const { openDisplayStream, openProcessAudio, openSimulatorInput } = require('../index.js');

const { values: args } = parseArgs({
  options: {
    'boot-temp': { type: 'boolean', default: false },
    'music': { type: 'string' },
    'seconds': { type: 'string', default: '8' },
    'source': { type: 'string', default: 'display' },
    'udid': { type: 'string' },
  },
});
if (!args.music || !fs.existsSync(args.music)) throw new Error('pass --music <audio file>');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const simctl = (...argv) => execFileSync('xcrun', ['simctl', ...argv], { encoding: 'utf8' }).trim();
const seconds = Number(args.seconds);
const failures = [];

// ── Ogg Opus (RFC 7845), one packet per page ────────────────────────────────────────────────

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let crc = index << 24;
  for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  return crc >>> 0;
});
const oggCrc = (bytes) => {
  let crc = 0;
  for (const byte of bytes) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]) >>> 0;
  return crc;
};
const PRE_SKIP = 312;
const oggWriter = (file) => {
  const out = fs.openSync(file, 'w');
  let sequence = 0;
  const page = (packet, granule, flags) => {
    const lacing = [
      ...Array.from({ length: Math.floor(packet.length / 255) }, () => 255),
      packet.length % 255,
    ];
    const header = Buffer.alloc(27 + lacing.length);
    header.write('OggS', 0);
    header[5] = flags;
    header.writeBigInt64LE(BigInt(granule), 6);
    header.writeUInt32LE(0x4c4f4245, 14);
    header.writeUInt32LE(sequence++, 18);
    header[26] = lacing.length;
    Buffer.from(lacing).copy(header, 27);
    const bytes = Buffer.concat([header, packet]);
    bytes.writeUInt32LE(oggCrc(bytes), 22);
    fs.writeSync(out, bytes);
  };
  const head = Buffer.alloc(19);
  head.write('OpusHead', 0);
  head[8] = 1;
  head[9] = 2;
  head.writeUInt16LE(PRE_SKIP, 10);
  head.writeUInt32LE(48_000, 12);
  page(head, 0, 0x02);
  const vendor = Buffer.from('lobe');
  const tags = Buffer.alloc(16 + vendor.length);
  tags.write('OpusTags', 0);
  tags.writeUInt32LE(vendor.length, 8);
  vendor.copy(tags, 12);
  page(tags, 0, 0);
  let samples = 0;
  return {
    close: (last) => {
      if (last) page(last, (samples += 960), 0x04);
      fs.closeSync(out);
    },
    write: (packet) => page(packet, (samples += 960), 0),
  };
};

// ── Capture ─────────────────────────────────────────────────────────────────────────────────

const outPath = path.join(os.tmpdir(), `lobe-audio-smoke-${process.pid}.opus`);
const ogg = oggWriter(outPath);
const packets = [];
const onPacket = (packet) => packets.push(packet);

let capture;
let cleanup = () => {};
if (args.source === 'display') {
  capture = openDisplayStream(
    { bitrate: 2_000_000, codec: 'h264', height: 360, width: 640 },
    { onAudio: onPacket, onFrame: () => {} },
  );
  await sleep(500);
  const player = spawn('afplay', ['-t', String(seconds + 1), args.music], { stdio: 'ignore' });
  cleanup = () => player.kill();
} else {
  let udid = args.udid;
  let tempUdid;
  if (args['boot-temp']) {
    const runtime = JSON.parse(simctl('list', 'runtimes', '-j')).runtimes.findLast(
      (item) => item.isAvailable && item.platform === 'iOS',
    );
    const deviceType = runtime.supportedDeviceTypes.findLast(
      (type) => type.productFamily === 'iPhone',
    );
    tempUdid = simctl(
      'create',
      `lobe-audio-smoke-${process.pid}`,
      deviceType.identifier,
      runtime.identifier,
    );
    udid = tempUdid;
    simctl('boot', udid);
    spawnSync('xcrun', ['simctl', 'bootstatus', udid, '-b'], { stdio: 'ignore' });
  }
  if (!udid) throw new Error('pass --udid <booted udid> or --boot-temp');

  const music = fs.readFileSync(args.music);
  let playing = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/playing') {
      playing = true;
      res.end();
      return;
    }
    if (req.url === '/music') {
      res.writeHead(200, { 'content-length': music.length, 'content-type': 'audio/mpeg' });
      res.end(music);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="margin:0;height:100vh;background:#036"><audio id=a src="/music" preload=auto></audio><script>
addEventListener('touchend',()=>{a.play().then(()=>{document.body.style.background='#0a0';fetch('/playing')})});</script></body>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  simctl('openurl', udid, `http://127.0.0.1:${server.address().port}/`);
  await sleep(3000);

  const developerDir = execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim();
  // Touches sent before `hid-ready` are dropped.
  const { promise: ready, resolve: onReady } = Promise.withResolvers();
  const input = openSimulatorInput(
    { developerDir, udid },
    { onEvent: (event) => event.type === 'hid-ready' && onReady() },
  );
  await Promise.race([ready, sleep(10_000)]);
  // Safari only plays sound after a touch; the page reports once playback has started.
  for (let attempt = 0; attempt < 5 && !playing; attempt++) {
    input.touch('down', [{ x: 0.5, y: 0.5 }]);
    await sleep(80);
    input.touch('up', [{ x: 0.5, y: 0.5 }]);
    await sleep(1500);
  }
  input.close();
  if (!playing) failures.push('Safari in the Simulator never started playing');

  const ps = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  const line = ps.split('\n').find((row) => row.includes('launchd_sim') && row.includes(udid));
  const rootPid = Number(line?.trim().split(/\s+/)[0]);
  if (!rootPid) throw new Error(`no launchd_sim for ${udid}`);
  capture = openProcessAudio(
    { rootPid },
    { onEvent: (event) => console.log('event', JSON.stringify(event)), onPacket },
  );
  cleanup = () => {
    server.close();
    if (tempUdid) {
      spawnSync('xcrun', ['simctl', 'shutdown', tempUdid], { stdio: 'ignore' });
      spawnSync('xcrun', ['simctl', 'delete', tempUdid], { stdio: 'ignore' });
    }
  };
}

const perSecond = [];
const levels = [];
for (let t = 1; t <= seconds; t++) {
  const before = packets.length;
  await sleep(1000);
  perSecond.push(packets.length - before);
  levels.push(capture.stats().audioLevelDb);
  console.log(`t=${t}s packets=${perSecond.at(-1)} level=${levels.at(-1)?.toFixed(1) ?? '-'} dBFS`);
}
const stats = capture.stats();
capture.close();
cleanup();

const last = packets.pop();
for (const packet of packets) ogg.write(packet.data);
ogg.close(last?.data);

// Every packet is a single 20 ms CELT fullband stereo-or-mono frame: TOC config 31, code 0.
const badToc = packets.filter(
  (packet) => packet.data[0] >> 3 !== 31 || (packet.data[0] & 3) !== 0,
).length;
const gaps = packets.slice(1).filter((packet, index) => {
  const step = (packet.captureUs - packets[index].captureUs) / 1000;
  return step < 10 || step > 40;
}).length;

const decoded = spawnSync(
  'ffmpeg',
  ['-hide_banner', '-v', 'info', '-i', outPath, '-af', 'volumedetect', '-f', 'null', '-'],
  {
    encoding: 'utf8',
  },
);
const meanVolume = Number(/mean_volume: (-?[\d.]+) dB/.exec(decoded.stderr)?.[1]);
const decodedSeconds = /time=(\d+):(\d+):([\d.]+)/g;
let lastTime = 0;
for (const match of decoded.stderr.matchAll(decodedSeconds))
  lastTime = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
const decodeErrors = decoded.stderr.split('\n').filter((row) => /error|invalid/i.test(row)).length;
fs.rmSync(outPath, { force: true });

const steady = perSecond.slice(2);
const rate = steady.reduce((sum, count) => sum + count, 0) / Math.max(1, steady.length);
const loudest = Math.max(...levels.filter((level) => level !== null));
console.log(
  `packets=${packets.length + 1} rate=${rate.toFixed(1)}/s avgSize=${(packets.reduce((s, p) => s + p.data.length, 0) / Math.max(1, packets.length)).toFixed(0)}B badToc=${badToc} timingGaps=${gaps} loudest=${loudest.toFixed(1)} dBFS stats=${JSON.stringify(stats)}`,
);
console.log(
  `ffmpeg decoded ${lastTime.toFixed(2)} s, mean_volume=${meanVolume} dB, errors=${decodeErrors}`,
);

if (rate < 48 || rate > 52) failures.push(`${rate.toFixed(1)} packets/s, expected 50`);
if (badToc) failures.push(`${badToc} packets are not 20 ms CELT fullband`);
if (gaps > packets.length * 0.02) failures.push(`${gaps} capture-time gaps`);
if (!(loudest > -50))
  failures.push(`captured level ${loudest} dBFS: the music did not reach the capture`);
if (!(meanVolume > -55))
  failures.push(`decoded mean volume ${meanVolume} dB: no music in the Opus stream`);
if (Math.abs(lastTime - (packets.length + 1) * 0.02) > 0.2) failures.push(`decoded ${lastTime} s`);
if (decodeErrors) failures.push(`${decodeErrors} ffmpeg errors`);
console.log(failures.length ? `AUDIO FAIL: ${failures.join('; ')}` : 'AUDIO OK');
process.exit(failures.length ? 1 : 0);
