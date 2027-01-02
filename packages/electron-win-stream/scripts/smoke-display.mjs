// Smoke test on Windows, run in the signed-in user's session: streams the primary display for a
// few seconds into an Annex-B .h264 file, asks for a keyframe and a lower bitrate halfway, and
// prints frames, keyframes, bitrate and encoder each second.
// node scripts/smoke-display.mjs [--seconds 10] [--width 1920 --height 1080] [--out display.h264]
//   [--keep-bitrate] [--no-keyframe] [--default-timer] [--stall-ms N]
// --stall-ms blocks the JS thread for N ms at second 3, as a busy stream host would: frames that
// cannot be queued are dropped and a keyframe must follow (keyAfterStallMs).
import { createWriteStream } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const stream = require('../index.js');

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
};
const seconds = Number(arg('seconds', 10));
const width = Number(arg('width', 1920));
const height = Number(arg('height', 1080));
const out = createWriteStream(arg('out', 'display.h264'));
const START = Buffer.from([0, 0, 0, 1]);
// As the stream host does: libdatachannel's pacer and the encoder's event polling need a 1 ms timer.
if (!process.argv.includes('--default-timer'))
  console.log('timer raised', stream.raiseTimerResolution());

const toAnnexB = (frame) => {
  const parts = [];
  for (const set of frame.paramSets ?? []) parts.push(START, set);
  for (let offset = 0; offset < frame.data.length;) {
    const length = frame.data.readUInt32BE(offset);
    parts.push(START, frame.data.subarray(offset + 4, offset + 4 + length));
    offset += 4 + length;
  }
  return Buffer.concat(parts);
};

const stallMs = Number(arg('stall-ms', 0));
let stallEndedAt;
let keyAfterStall;
let frames = 0;
let keys = 0;
let bytes = 0;
let encodeMs = 0;
let total = 0;
let firstKeyAfterRequest;
let requestedAt;
const video = stream.openDisplayStream(
  { bitrate: 8_000_000, frameRate: 60, height, width },
  {
    onEvent: (event) => console.log('event', JSON.stringify(event)),
    onFrame: (frame) => {
      if (total === 0 && !frame.key) console.log('first frame is not a keyframe');
      frames++;
      total++;
      bytes += frame.data.length;
      encodeMs += (frame.encodedUs - frame.captureUs) / 1000;
      if (frame.key) {
        keys++;
        if (stallEndedAt && keyAfterStall === undefined) keyAfterStall = Date.now() - stallEndedAt;
        if (requestedAt && firstKeyAfterRequest === undefined)
          firstKeyAfterRequest = Date.now() - requestedAt;
      }
      out.write(toAnnexB(frame));
    },
  },
);
const started = Date.now();
const tick = setInterval(() => {
  const second = Math.round((Date.now() - started) / 1000);
  console.log(
    'second',
    second,
    'fps',
    frames,
    'keys',
    keys,
    'kbps',
    Math.round((bytes * 8) / 1000),
    'encodeMs',
    frames ? (encodeMs / frames).toFixed(1) : '-',
    JSON.stringify(video.stats()),
  );
  frames = 0;
  keys = 0;
  bytes = 0;
  encodeMs = 0;
  if (stallMs && second === 3) {
    const until = Date.now() + stallMs;
    while (Date.now() < until);
    stallEndedAt = Date.now();
  }
  if (second === Math.floor(seconds / 2) && !process.argv.includes('--no-keyframe')) {
    requestedAt = Date.now();
    video.requestKeyframe();
  }
  if (second === Math.floor(seconds / 2) + 2 && !process.argv.includes('--keep-bitrate')) {
    video.setBitrate(2_000_000);
  }
}, 1000);
setTimeout(() => {
  clearInterval(tick);
  const finalStats = video.stats();
  video.close();
  out.end(() => {
    console.log('total', total, 'keyframeAfterRequestMs', firstKeyAfterRequest ?? 'none');
    if (stallMs) {
      console.log(
        'stall',
        stallMs,
        'queueDropped',
        finalStats.queueDropped,
        'keyAfterStallMs',
        keyAfterStall ?? 'none',
      );
    }
    console.log('DONE');
  });
}, seconds * 1000);
