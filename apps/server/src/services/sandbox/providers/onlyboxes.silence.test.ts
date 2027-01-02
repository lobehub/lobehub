// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import type { MarketService } from '@/server/services/market';

/** Longer than the limits below, whose clock in undici is about a second off. */
const SILENCE_MS = 2500;
const original = getGlobalDispatcher();
const impatient = new Agent({ bodyTimeout: 200, headersTimeout: 200 });
let server: Server;

beforeAll(async () => {
  setGlobalDispatcher(impatient);
  server = createServer((_, response) => {
    setTimeout(
      () => response.end(JSON.stringify({ exit_code: 0, stderr: '', stdout: 'built' })),
      SILENCE_MS,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  vi.doMock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://lobehub.example.com' } }));
  vi.doMock('@/envs/sandbox', () => ({
    sandboxEnv: {
      ONLYBOXES_BASE_URL: `http://127.0.0.1:${port}`,
      ONLYBOXES_JIT_SIGNING_KEY: 'jit-signing-key',
      ONLYBOXES_JIT_TTL_SEC: 900,
      ONLYBOXES_LEASE_TTL_SEC: 120,
    },
  }));
});

afterAll(async () => {
  setGlobalDispatcher(original);
  await impatient.destroy();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

it('waits for a command that is silent for longer than a connection may be', async () => {
  const { OnlyboxesSandboxProvider } = await import('./onlyboxes');
  const provider = new OnlyboxesSandboxProvider({
    marketService: {} as MarketService,
    topicId: 'topic-1',
    userId: 'user-1',
  });

  const result = await provider.callTool('runCommand', { command: 'make', timeout: 600_000 });
  expect(result).toMatchObject({ result: { exitCode: 0, stdout: 'built' }, success: true });
});
