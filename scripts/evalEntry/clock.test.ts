// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { withClock } from './clock';

const DAY = 86_400;

/** What a Node process started with that environment prints. */
const runShifted = (seconds: number, script: string) => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'eval-clock-')), 'clock.cjs');
  const env = withClock({ PATH: process.env.PATH }, seconds, file);
  return JSON.parse(execFileSync(process.execPath, ['-p', script], { encoding: 'utf8', env }));
};

describe('withClock', () => {
  it('moves the current time and nothing else', () => {
    const [now, created, called, given, elapsed] = runShifted(
      -DAY,
      `const start = performance.now();
       JSON.stringify([Date.now(), +new Date(), Date.parse(Date()), +new Date(5), performance.now() - start])`,
    );

    for (const time of [now, created, called])
      expect(Math.abs(time - (Date.now() - DAY * 1000))).toBeLessThan(10_000);
    expect(given).toBe(5);
    expect(elapsed).toBeLessThan(10_000);
  });

  it('keeps every date an instance of Date', () => {
    const [cloned, own, inherited] = runShifted(
      DAY,
      `class Day extends Date {}
       JSON.stringify([
         structuredClone(new Date()) instanceof Date,
         new Date().constructor === Date,
         new Day() instanceof Day && new Day() - Date.now() < 1000,
       ])`,
    );

    expect([cloned, own, inherited]).toEqual([true, true, true]);
  });

  it('is there in worker threads', () => {
    const now = runShifted(
      DAY,
      `const { MessageChannel, receiveMessageOnPort, Worker } = require('node:worker_threads');
       const { port1, port2 } = new MessageChannel();
       const done = new Int32Array(new SharedArrayBuffer(4));
       new Worker(
         'const { port, done } = require("node:worker_threads").workerData; port.postMessage(Date.now()); Atomics.store(done, 0, 1); Atomics.notify(done, 0)',
         { eval: true, transferList: [port2], workerData: { done, port: port2 } },
       ).unref();
       Atomics.wait(done, 0, 0, 10_000);
       receiveMessageOnPort(port1).message`,
    );

    expect(now - Date.now()).toBeGreaterThan(DAY * 1000 - 10_000);
  });
});
