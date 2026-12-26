// Smoke test for Simulator input injection through dtuhidd. Needs Xcode 27+ and an iOS runtime.
//   node scripts/smoke-hid.mjs --boot-temp
//   node scripts/smoke-hid.mjs --udid <booted udid>
// A page in Simulator Safari reports the touches, keys and visibility changes it sees back to this
// script's HTTP server, so each injected event is checked where it lands. Ends with `HID OK` or
// `HID FAIL: <reasons>`.
import { execFileSync, spawnSync } from 'node:child_process';
import http from 'node:http';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const { openSimulatorInput } = require('../index.js');

const { values: args } = parseArgs({
  options: { 'boot-temp': { type: 'boolean', default: false }, 'udid': { type: 'string' } },
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const simctl = (...argv) => execFileSync('xcrun', ['simctl', ...argv], { encoding: 'utf8' }).trim();
const developerDir = execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim();

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no">
<style>html,body{margin:0;height:100%;touch-action:none}input{position:fixed;left:10%;top:40%;width:80%;font-size:24px}</style>
<input id=field autocapitalize=off autocorrect=off>
<script>
const report=(o)=>fetch('/report?'+new URLSearchParams(o),{keepalive:true});
const pts=(e)=>[...e.touches].map(t=>(t.clientX/innerWidth).toFixed(3)).join(',');
addEventListener('touchstart',e=>report({ev:'touchstart',n:e.touches.length,x:pts(e)}));
addEventListener('touchend',e=>report({ev:'touchend',n:e.touches.length}));
field.addEventListener('input',()=>report({ev:'input',value:field.value}));
document.addEventListener('visibilitychange',()=>report({ev:'visibility',state:document.visibilityState}));
report({ev:'loaded'});
</script>`;

const events = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/report') events.push(Object.fromEntries(url.searchParams));
  res.writeHead(url.pathname === '/' ? 200 : 204, { 'content-type': 'text/html' });
  res.end(url.pathname === '/' ? PAGE : '');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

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
    `lobe-stream-hid-${process.pid}`,
    deviceType.identifier,
    runtime.identifier,
  );
  udid = tempUdid;
  simctl('boot', udid);
  spawnSync('xcrun', ['simctl', 'bootstatus', udid, '-b'], { stdio: 'ignore' });
  console.log(`booted ${deviceType.name} ${runtime.name} ${udid}`);
}
if (!udid) throw new Error('pass --udid <booted udid> or --boot-temp');

const waitFor = async (predicate, ms) => {
  for (const started = Date.now(); Date.now() - started < ms; await sleep(50)) {
    const found = events.find(predicate);
    if (found) return found;
  }
  return undefined;
};

const failures = [];
const check = async (name, predicate, ms = 3000) => {
  const found = await waitFor(predicate, ms);
  console.log(`${found ? 'ok  ' : 'FAIL'} ${name}${found ? ` ${JSON.stringify(found)}` : ''}`);
  if (!found) failures.push(name);
  return found;
};

simctl('openurl', udid, base);
await check('page loaded', (e) => e.ev === 'loaded', 15_000);

let ready;
let hidError;
const input = openSimulatorInput(
  { developerDir, udid },
  {
    onEvent: (event) => {
      if (event.type === 'hid-ready') ready = true;
      if (event.type === 'hid-error') hidError = event.message;
    },
  },
);
const readyStarted = Date.now();
while (!ready && !hidError && Date.now() - readyStarted < 40_000) await sleep(50);
console.log(
  ready
    ? `hid ready in ${Date.now() - readyStarted} ms`
    : `hid not ready: ${hidError ?? 'timeout'}`,
);
if (!ready) failures.push(`hid not ready: ${hidError ?? 'timeout'}`);

if (ready) {
  // One finger at the horizontal center, below the text field.
  const tap = [{ x: 0.5, y: 0.7 }];
  input.touch('down', tap);
  input.touch('up', tap);
  const touch = await check('single touch', (e) => e.ev === 'touchstart' && e.n === '1');
  if (touch && Math.abs(Number(touch.x) - 0.5) > 0.05)
    failures.push(`touch landed at x=${touch.x}, expected 0.5`);
  await check('single touch end', (e) => e.ev === 'touchend');

  const pinch = [
    { x: 0.3, y: 0.7 },
    { x: 0.7, y: 0.7 },
  ];
  input.touch('down', pinch);
  input.touch(
    'move',
    pinch.map((p) => ({ x: p.x + (p.x < 0.5 ? -0.05 : 0.05), y: p.y })),
  );
  input.touch('up', pinch);
  await check('two-finger touch', (e) => e.ev === 'touchstart' && e.n === '2');

  // Focus the field, then type "ab" (USB HID usages 0x04, 0x05).
  input.touch('down', [{ x: 0.5, y: 0.42 }]);
  input.touch('up', [{ x: 0.5, y: 0.42 }]);
  await sleep(1000);
  for (const usage of [0x04, 0x05]) {
    input.key(usage, 'down');
    input.key(usage, 'up');
  }
  await check('keyboard typed "ab"', (e) => e.ev === 'input' && e.value === 'ab');

  input.button('home', 'down');
  input.button('home', 'up');
  await check(
    'home button backgrounds Safari',
    (e) => e.ev === 'visibility' && e.state === 'hidden',
  );
}

input.close();
server.close();
if (tempUdid) {
  spawnSync('xcrun', ['simctl', 'shutdown', tempUdid], { stdio: 'ignore' });
  spawnSync('xcrun', ['simctl', 'delete', tempUdid], { stdio: 'ignore' });
}
console.log(failures.length ? `HID FAIL: ${failures.join('; ')}` : 'HID OK');
process.exit(failures.length ? 1 : 0);
