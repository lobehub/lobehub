import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { GatewayClient, requestLoopTicket } from '@lobechat/device-gateway-client';
import { describe, expect, it, vi } from 'vitest';

import { runDelegatedAgent } from '../src/device/delegatedRun';

/**
 * Opt-in local upgrade/rollback gate. Build the CLI, select the dedicated
 * E2E home, LOBEHUB_SERVER and LOBEHUB_JWT, and set LOBEHUB_E2E_ALLOW_WRITES=1.
 * LOOP_TEST_AGENT_ID names an isolated personal go-v1 agent bound to a signed-in
 * CLI on LOOP_TEST_DEVICE_ID. Register it but do not run a device client.
 * Keep the host, account and database running, replacing only Go between runs:
 * LOOP_COMPAT_PHASE=base, extended, rollback. Set LOOP_TEST_PRIOR_TOPIC to the
 * printed extended topic on rollback. Topics remain in the disposable database
 * so the rollback can verify history and the irreversible engine binding.
 */
const phase = process.env.LOOP_COMPAT_PHASE;
const execute = promisify(execFile);
const binary = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/loop-delegate.mjs', import.meta.url));
const cli = async (...args: string[]) => {
  const { stdout } = await execute(process.execPath, [binary, ...args, '--json'], {
    timeout: 25_000,
  });
  return JSON.parse(stdout);
};
function required(key: string) {
  const value = process.env[key]?.trim();
  if (!value) throw new Error('Missing ' + key);
  return value;
}
function checkLoopback(raw: string) {
  const url = new URL(raw);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password
  )
    throw new Error('The compatibility fixture requires a local server and gateway.');
}
type Topic = { id: string; metadata?: { harness?: string; lastSettledOperationId?: string } };
const messages = async (id: string) =>
  (await cli('message', 'list', '--topic-id', id)) as { content: string; role: string }[];

describe.skipIf(!phase)('Go-only upgrade with a fixed host and CLI', () => {
  it('checks capability negotiation before writing, delivery and durable history', async () => {
    expect(['base', 'extended', 'rollback']).toContain(phase);
    const serverUrl = required('LOBEHUB_SERVER');
    checkLoopback(serverUrl);
    const auth = { serverUrl, token: required('LOBEHUB_JWT'), tokenType: 'jwt' } as const;
    const agentId = required('LOOP_TEST_AGENT_ID');
    const deviceId = required('LOOP_TEST_DEVICE_ID');
    const { userId } = await cli('whoami');
    expect(typeof userId).toBe('string');
    const topics = async () =>
      (await cli('topic', 'list', '--agent-id', agentId, '--limit', '100')) as Topic[];
    const previous = await topics();
    const marker = 'LOOPDELEGATE' + Date.now();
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
    const delivered: string[] = [];
    const completed: string[] = [];
    const errors: unknown[] = [];
    gateway.on('error', (error) => errors.push(error));
    gateway.on('tool_call_request', async (request) => {
      const { toolCall, operationId } = request;
      if (
        toolCall.identifier !== 'lobe-heterogeneous-agent' ||
        toolCall.apiName !== 'runAgent' ||
        !toolCall.arguments.includes(marker)
      ) {
        errors.push(new Error('Unexpected call on the isolated device.'));
        return;
      }
      delivered.push(operationId);
      try {
        await runDelegatedAgent(request, { client: gateway, deviceId, getAuth: () => auth }, [
          fixture,
        ]);
        completed.push(operationId);
      } catch (error) {
        errors.push(error);
      }
    });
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
      if (phase !== 'extended') {
        await expect(send()).rejects.toThrow(/does not support the requested turn/);
        expect((await topics()).map((t) => t.id)).toEqual(previous.map((t) => t.id));
        if (phase === 'rollback') {
          const id = required('LOOP_TEST_PRIOR_TOPIC');
          expect(previous.find((t) => t.id === id)?.metadata?.harness).toBe('go-v1');
          const rows = await messages(id);
          const prompt = rows.find((row) => row.role === 'user')?.content;
          expect(prompt).toMatch(/^LOOPDELEGATE\d+$/);
          expect(rows.find((row) => row.role === 'assistant')?.content).toBe(
            'Synthetic device answered ' + prompt + '.',
          );
        }
        expect(delivered).toEqual([]);
      } else {
        const { operationId, topicId } = await send();
        expect(operationId).toMatch(/^op_go_[\da-f]{32}$/);
        expect(previous.some((t) => t.id === topicId)).toBe(false);
        await vi.waitFor(() => expect(completed).toEqual([operationId]), { timeout: 25_000 });
        await vi.waitFor(
          async () => {
            const row = (await topics()).find((t) => t.id === topicId);
            expect(row?.metadata).toMatchObject({
              harness: 'go-v1',
              lastSettledOperationId: operationId,
            });
          },
          { timeout: 20_000, interval: 500 },
        );
        const rows = await messages(topicId);
        expect(rows).toHaveLength(2);
        expect(rows.find((r) => r.role === 'user')?.content).toBe(marker);
        expect(rows.find((r) => r.role === 'assistant')?.content).toBe(
          'Synthetic device answered ' + marker + '.',
        );
        expect(delivered).toEqual([operationId]);
        console.info('Rollback fixture LOOP_TEST_PRIOR_TOPIC=' + topicId);
      }
      expect(errors).toHaveLength(0);
    } finally {
      await gateway.disconnect();
    }
  }, 90_000);
});
