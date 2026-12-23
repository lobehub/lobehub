// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ToolDefinitionSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { ToolExecutionService } from '../toolExecution';
import { BuiltinToolsExecutor } from '../toolExecution/builtin';
import {
  describeDeviceTimeout,
  describeFailedCall,
  describeMissingDevice,
  type FailedCall,
} from './deviceFailure';

vi.mock('@/envs/gateway', () => ({
  gatewayEnv: {
    DEVICE_GATEWAY_SERVICE_TOKEN: 'token',
    DEVICE_GATEWAY_URL: 'https://gateway.example.com',
  },
}));
vi.mock('@/server/services/mcp/featureGate', () => ({ isMcpAppsEnabled: async () => false }));
vi.mock('@/server/services/deviceGateway/deviceChannels', () => ({
  resolveMcpClientKinds: async () => ['desktop'],
  resolveMcpDeviceFeatures: async () => [],
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const stdio = { args: [], command: 'node', name: 'local', type: 'stdio' };
const tools = {
  builtin: create(ToolDefinitionSchema, { executor: 'device', scopes: ['builtin', 'builtin'] }),
  mcp: create(ToolDefinitionSchema, {
    executor: 'device',
    scopes: ['mcp', 'mcp', 'mcp.device.v1'],
  }),
};
type Kind = keyof typeof tools;

/** The same call in the previous engine, down to the request it sends. */
async function previousEngine(kind: Kind, gateway: () => Promise<Response>, workspaceId?: string) {
  const send = vi.fn(gateway);
  vi.stubGlobal('fetch', send);
  const context = {
    activeDeviceId: 'device-1',
    activeDeviceScope: workspaceId ? 'workspace' : 'personal',
    toolManifestMap: { local: { mcpParams: stdio } },
    userId: 'user-1',
    workspaceId,
  };
  const service = new ToolExecutionService({
    builtinToolsExecutor: new BuiltinToolsExecutor({} as never, 'user-1'),
    mcpService: {} as never,
  });
  const { content, error, success } = await service.executeTool(
    (kind === 'mcp'
      ? { apiName: 'show', arguments: '{}', id: 'call', identifier: 'local', type: 'mcp' }
      : {
          apiName: 'readFile',
          arguments: '{"path":"/tmp/a"}',
          id: 'call',
          identifier: 'lobe-local-system',
          type: 'builtin',
        }) as never,
    context as never,
  );
  expect(success).toBe(false);
  return { result: stored({ content, error: error as never }), sent: send.mock.calls.length };
}
/** The error column is JSON. */
const stored = (value: FailedCall): FailedCall => JSON.parse(JSON.stringify(value));

const refused = (status: number, body: string) => async () => new Response(body, { status });
const replied = (body: object) => async () => Response.json({ success: false, ...body });
const noClient = JSON.stringify({ error: 'NO_CAPABLE_CONNECTION', success: false });

describe.each(['builtin', 'mcp'] as const)('a failed %s call on a device', (kind) => {
  it.each([
    {
      name: 'an offline device',
      gateway: refused(503, 'DEVICE_OFFLINE'),
      receipt: { content: 'Device offline', error: { code: 'DEVICE_OFFLINE' }, executed: false },
      message: 'DEVICE_OFFLINE',
    },
    {
      name: 'an unreachable gateway',
      gateway: async () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      },
      receipt: { content: '', error: { code: 'DEVICE_GATEWAY_UNREACHABLE' }, executed: false },
      message: 'DEVICE_GATEWAY_UNREACHABLE: fetch failed',
    },
    {
      name: 'no client that can run the call',
      gateway: refused(503, noClient),
      receipt: { content: '', error: { code: 'DEVICE_NO_CAPABLE_CLIENT' }, executed: false },
      message: noClient,
    },
    {
      name: 'an error text of the device',
      gateway: replied({ content: 'partial output', error: 'command timed out' }),
      receipt: { content: 'partial output', error: 'command timed out' },
      message: 'command timed out',
    },
    {
      name: 'a device without output',
      gateway: replied({ content: '', error: 'No handler' }),
      receipt: { content: '', error: 'No handler' },
      message: 'No handler',
    },
    {
      name: 'a device that gives no reason',
      gateway: replied({ content: 'exit code 1' }),
      receipt: { content: 'exit code 1' },
      message: 'exit code 1',
    },
    {
      name: 'structured output',
      gateway: replied({ content: { lines: 2 }, error: 'bad exit' }),
      receipt: { content: { lines: 2 }, error: 'bad exit' },
      message: 'bad exit',
    },
  ])('reports $name as the previous engine does', async ({ gateway, receipt, message }) => {
    const { result, sent } = await previousEngine(kind, gateway);
    expect(sent).toBe(1);
    expect(result.error).toEqual({
      kind: 'stop',
      message,
      ...(kind === 'mcp' && { code: 'MCP_DEVICE_EXECUTION_ERROR' }),
    });
    expect(stored(describeFailedCall({ success: false, ...receipt }, tools[kind]))).toEqual(result);
  });

  it('reports a missing answer as the previous engine does', async () => {
    const { result } = await previousEngine(kind, async () => {
      throw Object.assign(new Error('The operation was aborted due to timeout'), {
        name: 'TimeoutError',
      });
    });
    expect(stored(describeDeviceTimeout(tools[kind]))).toEqual(result);
  });
});

it('keeps the fields of a structured device error', async () => {
  const error = { code: 'RATE_LIMITED', message: 'slow down', path: '/tmp' };
  const { result } = await previousEngine('builtin', replied({ content: 'slow down', error }));
  expect(result.error).toEqual({ ...error, kind: 'stop' });
  expect(
    stored(describeFailedCall({ content: 'slow down', error, success: false }, tools.builtin)),
  ).toEqual(result);
});

it('reports a workspace device that was removed as the previous engine does', async () => {
  const { result, sent } = await previousEngine('builtin', refused(500, ''), 'workspace-1');
  expect(sent).toBe(0);
  expect(result.error).toMatchObject({ code: 'DEVICE_NOT_FOUND', deviceId: 'device-1' });
  expect(
    stored(describeMissingDevice({ deviceId: 'device-1', workspaceId: 'workspace-1' })),
  ).toEqual(result);
});
