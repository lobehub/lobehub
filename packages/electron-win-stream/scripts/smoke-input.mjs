// Smoke test on Windows, run in the signed-in user's session: prints the primary display and
// whether it is locked; with --input, circles the cursor over the display for 3 s and puts it in
// the centre. No clicks, no keys.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const stream = require('../index.js');

if (!stream.isSupported()) {
  console.error('electron-win-stream did not load');
  process.exit(1);
}
console.log('mainDisplay', JSON.stringify(stream.mainDisplay()));
console.log('screenLocked', stream.screenLocked());

if (process.argv.includes('--input')) {
  const input = stream.openDisplayInput();
  const started = Date.now();
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      const t = (Date.now() - started) / 1000;
      if (t > 3) {
        clearInterval(timer);
        resolve();
        return;
      }
      input.move(0.5 + 0.3 * Math.cos(t * 4), 0.5 + 0.3 * Math.sin(t * 4));
    }, 16);
  });
  input.move(0.5, 0.5);
  input.close();
  console.log('input done');
}
