// @vitest-environment node
import { createTRPCClient, httpLink, TRPCClientError } from '@trpc/client';
import { TRPCError } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import superjson from 'superjson';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConnectorModel } from '@/database/models/connector';
import { createMCPError } from '@/libs/mcp/types';
import type * as ConnectorSyncModule from '@/server/services/connector/sync';
import {
  ConnectorDeviceOwnerOnlyError,
  ConnectorNoMcpEndpointError,
} from '@/server/services/connector/sync';
import { McpBoundDeviceUnavailableError } from '@/server/services/mcp/deviceTunnel';

import { connectorRouter } from './connector';

vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/connector', () => ({ ConnectorModel: vi.fn() }));
vi.mock('@/database/models/connectorTool', () => ({ ConnectorToolModel: vi.fn() }));
vi.mock('@/database/models/plugin', () => ({ PluginModel: vi.fn() }));
const workspaceMocks = vi.hoisted(() => ({
  getConnectorMemberManage: vi.fn(async () => 'all_members' as const),
}));
vi.mock('@/database/models/workspace', () => ({
  WorkspaceModel: vi.fn(function () {
    return workspaceMocks;
  }),
}));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => ({}) },
}));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return {
    requireWorkspaceRoleWhenScoped: () => trpc.middleware((opts) => opts.next()),
    wsCompatProcedure: trpc.procedure,
  };
});
vi.mock('@/libs/trpc/lambda/middleware', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return {
    serverDatabase: trpc.middleware((opts) =>
      opts.next({ ctx: { ...opts.ctx, serverDB: {} as never } }),
    ),
  };
});

const sync = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/connector/sync', async (importOriginal) => ({
  ...(await importOriginal<typeof ConnectorSyncModule>()),
  syncConnectorToolsById: sync,
}));

const id = '9f1f6f30-0000-4000-8000-000000000001';

describe('connectorRouter.syncTools', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ConnectorModel).mockImplementation(function () {
      return { findById: vi.fn().mockResolvedValue({ id, userId: 'creator' }) } as never;
    });
  });

  const caller = () => connectorRouter.createCaller({ userId: 'creator' } as never);

  it('preserves a typed rejection and its structured reason for the client', async () => {
    sync.mockRejectedValue(
      new TRPCError({
        cause: { data: { code: 'StdioDesktopOnly' } },
        code: 'BAD_REQUEST',
        message: 'Stdio MCP type is not supported in web environment.',
      }),
    );
    await expect(caller().syncTools({ id })).rejects.toMatchObject({
      cause: { data: { code: 'StdioDesktopOnly' } },
      code: 'BAD_REQUEST',
    });
  });

  it('serializes the reason into data.errorData over the real tRPC transport', async () => {
    sync.mockRejectedValue(
      new TRPCError({
        cause: { data: { code: 'StdioDesktopOnly' } },
        code: 'BAD_REQUEST',
        message: 'Stdio MCP type is not supported in web environment.',
      }),
    );
    const client = createTRPCClient<typeof connectorRouter>({
      links: [
        httpLink({
          url: 'http://localhost/trpc',
          transformer: superjson,
          fetch: (url, options) =>
            fetchRequestHandler({
              createContext: async () => ({ userId: 'creator' }) as never,
              endpoint: '/trpc',
              req: new Request(url, options),
              router: connectorRouter,
            }),
        }),
      ],
    });

    const error = await client.syncTools.mutate({ id }).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(TRPCClientError);
    expect(error).toMatchObject({
      data: {
        code: 'BAD_REQUEST',
        errorData: { code: 'StdioDesktopOnly' },
        httpStatus: 400,
      },
    });
  });

  it('drops the auto tools the server no longer lists only for an install', async () => {
    sync.mockResolvedValue({ toolCount: 1 });

    await caller().syncTools({ id, pruneMissingAutoTools: true });
    await caller().syncTools({ id });

    expect(sync).toHaveBeenNthCalledWith(1, id, expect.anything(), {
      pruneMissingAutoTools: true,
    });
    expect(sync).toHaveBeenNthCalledWith(2, id, expect.anything(), {
      pruneMissingAutoTools: undefined,
    });
  });

  it('reports a bound device that cannot list the tools as a precondition, naming it', async () => {
    sync.mockRejectedValue(new McpBoundDeviceUnavailableError('nas', 'offline', 'devbox-b'));
    await expect(caller().syncTools({ id })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: expect.stringContaining('"devbox-b", which is offline'),
    });
  });

  it('rejects a connector with no MCP server to list as a bad request with its reason', async () => {
    sync.mockRejectedValue(new ConnectorNoMcpEndpointError());
    await expect(caller().syncTools({ id })).rejects.toMatchObject({
      cause: { data: { code: 'NoMcpEndpoint' } },
      code: 'BAD_REQUEST',
      message: 'Connector has no MCP server URL configured',
    });
  });

  it('reports a device connector only its creator can refresh as a precondition', async () => {
    sync.mockRejectedValue(new ConnectorDeviceOwnerOnlyError('NAS'));
    await expect(caller().syncTools({ id })).rejects.toMatchObject({
      cause: { data: { code: 'DeviceOwnerOnly' } },
      code: 'PRECONDITION_FAILED',
      message: expect.stringContaining('only the member who set it up'),
    });
  });

  it('reports credentials that need reconnecting as a precondition, not a sign-out', async () => {
    sync.mockRejectedValue(
      createMCPError('AUTHORIZATION_ERROR', 'Reconnect this connector to continue.'),
    );
    await expect(caller().syncTools({ id })).rejects.toMatchObject({
      cause: { data: { type: 'AUTHORIZATION_ERROR' } },
      code: 'PRECONDITION_FAILED',
      message: 'Reconnect this connector to continue.',
    });
  });

  it('still wraps unexpected upstream failures', async () => {
    sync.mockRejectedValue(new Error('connection reset'));
    await expect(caller().syncTools({ id })).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Failed to fetch tools from MCP server: connection reset',
    });
  });
});
