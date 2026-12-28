// @vitest-environment node
import type { Server } from 'node:http';

import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { startStandalone } from './startStandalone';

const env = { HONO_HOST: '127.0.0.1', HONO_PORT: '0', NODE_ENV: 'development' };
let running: Server | undefined;

afterEach(async () => {
  await new Promise((resolve) => (running ? running.close(resolve) : resolve(undefined)));
  running = undefined;
});

describe('startStandalone', () => {
  it('replaces the previous server while a browser tab holds a WebSocket open', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const first = await startStandalone(new Hono(), { env });
    const { port } = first.server.address() as { port: number };
    const socket = new WebSocket(`ws://127.0.0.1:${port}/trpc/ws`, {
      origin: `http://127.0.0.1:${port}`,
    });
    await new Promise((resolve) => socket.once('open', resolve));

    const second = await startStandalone(new Hono(), { env });
    running = second.server;

    expect(second.server.listening).toBe(true);
    expect(first.server.listening).toBe(false);
  });
});
