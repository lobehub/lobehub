// Smoke test for pasteboard read/write. Uses a private named pasteboard, never the Mac's clipboard.
//   node scripts/smoke-clipboard.mjs
// Ends with `CLIPBOARD OK` or `CLIPBOARD FAIL: <reasons>`.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { readPasteboard, writePasteboard } = require('../index.js');

const name = `com.lobehub.stream-smoke.${process.pid}`;
const failures = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};

// Text, including characters outside ASCII.
const text = Buffer.from('串流剪贴板 smoke ✓ \n second line', 'utf8');
writePasteboard({ data: text, mime: 'text/plain' }, name);
const readText = readPasteboard(name);
check(readText?.mime === 'text/plain', `text read back as ${readText?.mime}`);
check(readText && Buffer.compare(readText.data, text) === 0, 'text changed on the way');

// A real PNG from the system, written and read back as an image.
const pngPath = path.join(os.tmpdir(), `lobe-clipboard-smoke-${process.pid}.png`);
execFileSync('sips', [
  '-s',
  'format',
  'png',
  '/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/GenericDocumentIcon.icns',
  '--out',
  pngPath,
]);
const png = fs.readFileSync(pngPath);
fs.rmSync(pngPath, { force: true });
writePasteboard({ data: png, mime: 'image/png' }, name);
const readImage = readPasteboard(name);
check(readImage?.mime === 'image/png', `image read back as ${readImage?.mime}`);
check(readImage && Buffer.compare(readImage.data, png) === 0, 'PNG bytes changed on the way');

// Rejections: text that is not UTF-8, an image that does not decode.
let rejected = 0;
for (const content of [
  { data: Buffer.from([0xff, 0xfe, 0x00]), mime: 'text/plain' },
  { data: Buffer.from('not a png'), mime: 'image/png' },
]) {
  try {
    writePasteboard(content, name);
  } catch {
    rejected++;
  }
}
check(rejected === 2, `${rejected} of 2 bad writes rejected`);

console.log(
  `text ${readText?.data.length} B, image ${readImage?.data.length} B (${png.length} B written), rejected ${rejected}`,
);
console.log(failures.length ? `CLIPBOARD FAIL: ${failures.join('; ')}` : 'CLIPBOARD OK');
process.exit(failures.length ? 1 : 0);
