/**
 * Runs Claude Code and copies its stdout through unchanged, while appending
 * every stdout line with its receive time to a JSONL trace the bench reads.
 *
 *   node traceClaude.mjs <real claude> [...claude args]
 *
 * Started by the `claude` shim next to this file, never by hand. The trace goes
 * to `$LOBEHUB_BENCH_CC_TRACE_DIR/<LOBEHUB_OPERATION_ID>.jsonl` (default dir:
 * `<os tmpdir>/lobehub-bench-cc-trace`), one entry per line:
 *
 *   {"event":"start","t":…}           this wrapper started
 *   {"event":"spawn","t":…}           Claude Code's process is running
 *   {"line":"<stdout line>","t":…}    one stream-json line, t = when it was read
 *   {"code":0,"event":"exit","signal":null,"t":…}
 *
 * `t` is epoch ms on this machine, the clock the bench's `sentAtEpoch` uses.
 * stdin and stderr are Claude Code's own (inherited), so permission answers and
 * live input still reach it directly. A failure to write the trace never
 * affects the run.
 */
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

const startedAt = Date.now();
const [real, ...args] = process.argv.slice(2);

const traceDir =
  process.env.LOBEHUB_BENCH_CC_TRACE_DIR || path.join(tmpdir(), 'lobehub-bench-cc-trace');
const traceId = (process.env.LOBEHUB_OPERATION_ID || `pid-${process.pid}-${startedAt}`).replaceAll(
  /[^\w.-]/g,
  '_',
);

let fd;
try {
  mkdirSync(traceDir, { recursive: true });
  fd = openSync(path.join(traceDir, `${traceId}.jsonl`), 'a');
} catch {
  fd = undefined;
}
const record = (entry) => {
  if (fd === undefined) return;
  try {
    writeSync(fd, `${JSON.stringify(entry)}\n`);
  } catch {
    fd = undefined;
  }
};
record({ event: 'start', t: startedAt });

const child = spawn(real, args, { stdio: ['inherit', 'pipe', 'inherit'] });
child.once('spawn', () => record({ event: 'spawn', t: Date.now() }));
child.once('error', (error) => {
  record({ event: 'error', message: error.message, t: Date.now() });
  process.exitCode = 127;
});

// The reader (`lh hetero exec`) may go away first; that must not crash us
// before Claude Code is told to stop.
process.stdout.on('error', () => {});

const decoder = new StringDecoder('utf8');
let pending = '';
const takeLines = (text, t) => {
  pending += text;
  let newline = pending.indexOf('\n');
  while (newline !== -1) {
    const line = pending.slice(0, newline);
    pending = pending.slice(newline + 1);
    if (line.trim()) record({ line, t });
    newline = pending.indexOf('\n');
  }
};

child.stdout.on('data', (chunk) => {
  const t = Date.now();
  if (!process.stdout.write(chunk)) {
    child.stdout.pause();
    process.stdout.once('drain', () => child.stdout.resume());
  }
  takeLines(decoder.write(chunk), t);
});
child.stdout.once('end', () => {
  takeLines(decoder.end(), Date.now());
  if (pending.trim()) record({ line: pending, t: Date.now() });
  pending = '';
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));

child.once('close', (code, signal) => {
  record({ code, event: 'exit', signal, t: Date.now() });
  if (fd !== undefined) closeSync(fd);
  // No process.exit(): stdout to a pipe is asynchronous on macOS, and exiting
  // here could cut the last lines Claude Code wrote.
  process.exitCode = code ?? 128 + (constants.signals[signal] ?? 1);
});
