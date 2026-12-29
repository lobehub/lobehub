import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ToolCallRequestMessage } from '@lobechat/device-gateway-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runDeviceMcp } from './goMcp';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'device-mcp-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('LOBEHUB_JWT', 'not-for-stdio');
  vi.stubEnv('LOBEHUB_CLI_API_KEY', 'not-for-stdio');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { force: true, recursive: true });
});

function fixture() {
  const request: ToolCallRequestMessage = {
    requestId: 'internal-gateway-id',
    operationId: 'op_1798459200000_agt_a_tpc_mcp_go_0123456789abcdef',
    timeout: 10000,
    completion: { toolCallId: 'call' },
    type: 'tool_call_request',
    toolCall: {
      apiName: 'execute',
      type: 'tool',
      identifier: 'lobe-device-mcp',
      arguments: JSON.stringify({
        actionId: 'action',
        dispatchId: 'dispatch',
        expiresAtMs: 1_800_000_000_000,
        proof: '1'.repeat(64),
      }),
    },
  };
  const client = { sendToolCallResponse: vi.fn(), reportToolCallCompletion: vi.fn() };
  return { request, client };
}

describe('authorized device MCP dispatch', () => {
  it.each(['ok', 'schema', 'readOnly', 'unavailable'] as const)(
    'rechecks the request inside a single real process before dispatch (%s)',
    async (mode) => {
      const trace = path.join(home, 'wire');
      const { request, client } = fixture();
      let claims = 0;
      const host = createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        if (
          req.url !== '/api/agent-runtime/v1/device/mcp' ||
          req.headers['x-api-key'] !== 'local' ||
          req.headers['x-workspace-id'] !== 'workspace' ||
          body.dispatchId !== 'dispatch' ||
          body.expiresAtMs !== 1_800_000_000_000 ||
          body.turnId !== 'op_1798459200000_agt_a_tpc_mcp_go_0123456789abcdef' ||
          body.deviceId !== 'device' ||
          body.toolCallId !== 'call' ||
          ++claims > 1
        ) {
          res.writeHead(409);
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            apiName: mode === 'unavailable' ? 'private-tool-not-found' : 'echo',
            expectedSchema: {
              type: 'object',
              properties: mode === 'schema' ? { privateField: { type: 'string' } } : {},
            },
            ...(mode === 'readOnly' && { requireReadOnly: true }),
            arguments: '{}',
            params: {
              name: 'fixture',
              type: 'stdio',
              command: process.execPath,
              args: [
                fileURLToPath(
                  new URL(
                    '../../../../src/libs/mcp/__tests__/fixtures/legacyStdio.mjs',
                    import.meta.url,
                  ),
                ),
                trace,
              ],
              env: { PATH: path.dirname(process.execPath) },
            },
          }),
        );
      });
      await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
      const { port } = host.address() as AddressInfo;
      const options = {
        client,
        deviceId: 'device',
        workspaceId: 'workspace',
        signal: new AbortController().signal,
        getAuth: () => ({
          serverUrl: 'http://127.0.0.1:' + port,
          userId: 'local',
          token: 'local',
          tokenType: 'apiKey' as const,
        }),
      };
      try {
        await runDeviceMcp(request, options);
        await expect(runDeviceMcp(request, options)).rejects.toThrow('rejected');
        const wire = await readFile(trace, 'utf8');
        expect(wire.match(/^spawn/gm)).toHaveLength(1);
        expect(wire.match(/tools\/call/g) ?? []).toHaveLength(mode === 'ok' ? 1 : 0);
        expect(wire).not.toContain('server/discover');
        expect(wire).not.toContain('not-for-stdio');
        const message = {
          ok: 'Stdio MCP tool succeeded',
          readOnly: 'no longer declares this MCP tool read-only',
          schema: 'input schema changed',
          unavailable: 'no longer available',
        }[mode];
        expect(client.sendToolCallResponse).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            requestId: request.requestId,
            result: { success: mode === 'ok', content: expect.stringContaining(message) },
          }),
        );
        const { result } = client.sendToolCallResponse.mock.calls[0][0];
        expect(result.content).not.toMatch(/privateField|private-tool-not-found|not-for-stdio/);
        if (mode !== 'ok') expect(result.content).toContain('did not run');
      } finally {
        host.closeAllConnections();
        await new Promise<void>((resolve) => host.close(() => resolve()));
      }
    },
  );
  it('refuses a managed credential and caller-supplied subprocess parameters', async () => {
    const { request, client } = fixture();
    const opts = {
      client,
      deviceId: 'device',
      signal: new AbortController().signal,
      getAuth: () => ({
        serverUrl: 'http://127.0.0.1:1',
        userId: 'local',
        token: 'local',
        tokenType: 'serviceToken' as const,
      }),
    };
    await expect(runDeviceMcp(request, opts)).rejects.toThrow('Invalid device MCP');
    request.toolCall.params = { type: 'stdio', name: 'spoofed', args: [], command: 'example' };
    await expect(
      runDeviceMcp(request, { ...opts, getAuth: () => ({ ...opts.getAuth(), tokenType: 'jwt' }) }),
    ).rejects.toThrow('Invalid device MCP');
    expect(client.sendToolCallResponse).not.toHaveBeenCalled();
  });
});
