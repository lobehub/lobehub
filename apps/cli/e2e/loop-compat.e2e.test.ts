import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { GatewayClient, requestLoopTicket } from '@lobechat/device-gateway-client';
import { describe, expect, it, vi } from 'vitest';

import { checkLoopback, required } from './fixtures/loop-env';

/**
 * Opt-in local gate. Build the CLI, select the dedicated E2E home,
 * LOBEHUB_SERVER and LOBEHUB_JWT, and set LOBEHUB_E2E_ALLOW_WRITES=1.
 * LOOP_TEST_AGENT_ID names an isolated personal go-v1 agent on a local
 * text-only model, LOOP_TEST_DEVICE_ID a CLI device registered exclusively on
 * the new gateway, without a running device client.
 */
const enabled = process.env.LOOP_COMPAT_DEVICE === '1';
const execute = promisify(execFile);
const binary = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const cli = async (...args: string[]) => {
  const { stdout } = await execute(process.execPath, [binary, ...args, '--json'], {
    timeout: 25_000,
  });
  return JSON.parse(stdout);
};
type Topic = { id: string; metadata?: { harness?: string; lastSettledOperationId?: string } };
const messages = async (id: string) =>
  (await cli('message', 'list', '--topic-id', id)) as { content: string; role: string }[];

describe.skipIf(!enabled)('A personal device on the Go gateway', () => {
  it('is used by an ordinary turn and refused before writing once offline', async () => {
    const serverUrl = required('LOBEHUB_SERVER');
    checkLoopback(serverUrl);
    const auth = { serverUrl, token: required('LOBEHUB_JWT'), tokenType: 'jwt' } as const;
    const agentId = required('LOOP_TEST_AGENT_ID');
    const deviceId = required('LOOP_TEST_DEVICE_ID');
    const { userId } = await cli('whoami');
    expect(typeof userId).toBe('string');
    // Check the full inventory. Once a fixture has 100 topics, a legitimate
    // insertion displaces the last row from page one.
    const topics = async () => {
      const rows = new Map<string, Topic>();
      const size = 100;
      for (let page = 1; ; page++) {
        const batch = (await cli(
          'topic',
          'list',
          '--agent-id',
          agentId,
          '--limit',
          String(size),
          '--page',
          String(page),
        )) as Topic[];
        for (const row of batch) {
          if (rows.has(row.id))
            throw new Error('Topic list changed or pagination repeated a topic.');
          rows.set(row.id, row);
        }
        if (batch.length < size) return [...rows.values()];
      }
    };
    const previous = await topics();
    const marker = 'LOOPDEVICE' + Date.now();
    const silence = () => {};
    const gateway = new GatewayClient({
      serverUrl,
      gatewayUrl: serverUrl,
      userId,
      deviceId,
      platform: process.platform,
      channel: 'cli',
      connectionId: 'compat-' + Date.now(),
      token: auth.token,
      tokenType: auth.tokenType,
      logger: { debug: silence, info: silence, error: silence, warn: silence },
      issueLoopTicket: async (target, workspace) => {
        if (target !== deviceId || workspace)
          throw new Error('Expected the personal fixture device.');
        const ticket = await requestLoopTicket(auth, { kind: 'device', deviceId });
        checkLoopback(ticket.gatewayUrl);
        return ticket;
      },
    });
    const errors: unknown[] = [];
    gateway.on('error', (error) => errors.push(error));
    gateway.on('tool_call_request', () => errors.push(new Error('Unexpected device call.')));
    try {
      let online = false;
      gateway.on('connected', () => {
        online = true;
      });
      await gateway.connect();
      await vi.waitFor(() => expect(online).toBe(true), { timeout: 10_000 });
      const send = () =>
        cli(
          'topic',
          'send',
          '--new',
          '--agent-id',
          agentId,
          '--device',
          deviceId,
          '--detach',
          '-c',
          marker,
        );
      const { operationId, topicId } = await send();
      expect(operationId).toMatch(/^op_go_[\da-f]{32}$/);
      await vi.waitFor(
        async () => {
          const row = (await topics()).find((t) => t.id === topicId);
          expect(row?.metadata).toMatchObject({
            harness: 'go-v1',
            lastSettledOperationId: operationId,
          });
        },
        { timeout: 30000, interval: 750 },
      );
      const rows = await messages(topicId);
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.role === 'user')?.content).toBe(marker);
      expect(rows.find((r) => r.role === 'assistant')?.content).toBeTruthy();
      await gateway.disconnect();
      await expect(send()).rejects.toThrow(/offline|unavailable|not online|not connected/i);
      expect((await topics()).map((t) => t.id).sort()).toEqual(
        [...previous.map((t) => t.id), topicId].sort(),
      );
      expect(errors).toHaveLength(0);
    } finally {
      await gateway.disconnect();
    }
  }, 90_000);
});
