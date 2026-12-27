import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

import type { SignalingChannel, SignalMessage } from '../../transport/signaling';

/**
 * The Swift publisher test tool (apps/stream-mac, LobeHubStreamLoopback), built with
 * `swift build --product LobeHubStreamLoopback`. Its signaling is JSON lines on stdin/stdout;
 * `{"event": …}` lines report what reaches it.
 */
export const loopbackBinary =
  process.env.LOBEHUB_STREAM_LOOPBACK ??
  path.resolve(__dirname, '../../../../../../..', 'stream-mac/.build/debug/LobeHubStreamLoopback');

export const loopbackAvailable = process.platform === 'darwin' && existsSync(loopbackBinary);

/**
 * Screen capture from two processes started by the same app at once fails on macOS: the capture
 * service interrupts the first stream and times the second out. Tests that capture take this lock
 * so a whole-directory run does not set them against each other.
 */
const CAPTURE_LOCK = '/tmp/lobehub-stream-capture-test.lock';
export const takeCaptureLock = async (ms = 120_000) => {
  const started = Date.now();
  for (;;) {
    try {
      mkdirSync(CAPTURE_LOCK);
      return () => rmSync(CAPTURE_LOCK, { force: true, recursive: true });
    } catch {
      // A lock left by a crashed run goes stale after two minutes.
      try {
        if (Date.now() - statSync(CAPTURE_LOCK).mtimeMs > 120_000)
          rmSync(CAPTURE_LOCK, { force: true, recursive: true });
      } catch {
        // released meanwhile
      }
      if (Date.now() - started > ms) throw new Error('capture lock timed out');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
};

export type ToolEvent = { type: string } & Record<string, unknown>;

export const until = async (done: () => boolean, ms = 10_000) => {
  const started = Date.now();
  while (!done()) {
    if (Date.now() - started > ms) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

export const startLoopback = (args: string[] = [], env: Record<string, string> = {}) => {
  // On loopback: the Application Firewall drops inbound UDP to this rebuilt, ad-hoc signed tool.
  const tool: ChildProcess = spawn(loopbackBinary, args, {
    env: { ...process.env, LOBEHUB_BIND_ADDRESS: '127.0.0.1', ...env },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const events: ToolEvent[] = [];
  const listeners = new Set<(message: SignalMessage) => void>();
  // Held until the viewer subscribes: the offer may come out before the test creates it.
  const held: SignalMessage[] = [];
  // INTEROP_TRANSCRIPT=<file> keeps both directions, for when the connection never comes up.
  const transcript = (line: string) => {
    if (process.env.INTEROP_TRANSCRIPT) appendFileSync(process.env.INTEROP_TRANSCRIPT, `${line}\n`);
  };
  createInterface({ input: tool.stdout! }).on('line', (line) => {
    transcript(`< ${line}`);
    let message: { event?: ToolEvent; signal?: SignalMessage };
    try {
      message = JSON.parse(line);
    } catch {
      return; // not one of the tool's lines
    }
    if (message.signal) {
      if (listeners.size === 0) held.push(message.signal);
      for (const listener of listeners) listener(message.signal);
    }
    if (message.event) events.push(message.event);
  });
  const send = (message: object) => {
    transcript(`> ${JSON.stringify(message)}`);
    tool.stdin!.write(`${JSON.stringify(message)}\n`);
  };
  const signaling: SignalingChannel = {
    onMessage: (listener) => {
      listeners.add(listener);
      for (const message of held.splice(0)) listener(message);
      return () => listeners.delete(listener);
    },
    send: (signal) => send({ signal }),
  };
  return {
    events,
    kill: () => tool.kill(),
    send,
    signaling,
    waitFor: async (type: string, ms?: number) => {
      await until(() => events.some((event) => event.type === type), ms);
      return events.find((event) => event.type === type)!;
    },
  };
};
