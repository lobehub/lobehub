import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createCallerFactory } from '@/libs/trpc/lambda';
import { trpc } from '@/libs/trpc/lambda/init';
import type * as CallerToken from '@/server/services/heterogeneousAgent/callerToken';
import type * as OperationPrincipal from '@/server/services/heterogeneousAgent/operationPrincipal';

import { apiKeyScopeGuard } from '../apiKeyScope';
import {
  HETERO_CALLER_FALLBACK_ROUTES,
  HETERO_OPERATION_ROUTE_CAPABILITIES,
} from '../heteroOperationEvidence';
import { oidcAuth } from '../oidcAuth';

const { authorizeCaller, resolveOperation } = vi.hoisted(() => ({
  authorizeCaller: vi.fn(),
  resolveOperation: vi.fn(),
}));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(async () => ({})) }));
vi.mock('@/server/services/heterogeneousAgent/callerToken', async (importOriginal) => ({
  ...(await importOriginal<typeof CallerToken>()),
  authorizeHeteroCallerToken: authorizeCaller,
}));
vi.mock('@/server/services/heterogeneousAgent/operationPrincipal', async (importOriginal) => ({
  ...(await importOriginal<typeof OperationPrincipal>()),
  resolveActiveHeteroOperationPrincipal: resolveOperation,
}));

// The same order as `authedProcedure`: oidcAuth resolves the principal, then the scope guard.
const authed = trpc.procedure.use(oidcAuth).use(apiKeyScopeGuard);

/** Which identity a request ran under: the run's own route (`scope`) or the caller. */
const principal = ({
  ctx,
}: {
  ctx: { heteroOperationScope?: string; userId?: string | null };
}) => ({
  scope: ctx.heteroOperationScope ?? null,
  userId: ctx.userId ?? null,
});

const testRouter = trpc.router({
  acceptance: trpc.router({ accept: authed.mutation(() => 'accepted') }),
  agentNotify: trpc.router({ notify: authed.mutation(principal) }),
  apiKey: trpc.router({ createApiKey: authed.mutation(() => 'minted') }),
  artboard: trpc.router({
    create: authed.mutation(() => 'created'),
    list: authed.query(() => 'artboards'),
    publish: authed.mutation(() => 'published'),
    unpublish: authed.mutation(() => 'unpublished'),
  }),
  agentTrace: trpc.router({ listOperations: authed.query(() => 'traces') }),
  botMessage: trpc.router({ sendMessage: authed.mutation(() => 'sent') }),
  connector: trpc.router({ list: authed.query(() => 'connectors') }),
  device: trpc.router({
    browseDirectory: authed.query(() => 'listing'),
    listDevices: authed.query(() => 'devices'),
    mintDeviceExecToken: authed.mutation(principal),
    mintWorkspaceConnectToken: authed.mutation(() => 'workspace-token'),
    updateDevice: authed.mutation(() => 'renamed'),
    wakeManagedDevice: authed.mutation(() => 'woken'),
  }),
  document: trpc.router({ updateDocument: authed.mutation(() => 'updated') }),
  file: trpc.router({
    createFile: authed
      .input(
        (input: unknown) =>
          input as { knowledgeBaseId?: string; parentId?: string; source?: string } | undefined,
      )
      .mutation(principal),
  }),
  user: trpc.router({ getUserState: authed.query(principal) }),
  task: trpc.router({ run: authed.mutation(() => 'started') }),
  verify: trpc.router({
    getVerifyState: authed.query(principal),
    submitCheckEvidence: authed.mutation(principal),
    uploadEvidence: authed.mutation(principal),
  }),
  workspace: trpc.router({
    delete: authed.mutation(() => 'deleted'),
    getById: authed.query(() => 'workspace'),
  }),
});

const createCaller = createCallerFactory(testRouter);

const callerToken = {
  aud: 'urn:lobehub:hetero-operation',
  capabilities: ['caller:act', 'hetero:ingest', 'hetero:finish'],
  exp: 2,
  iat: 1,
  iss: 'urn:lobehub:internal',
  jti: 'jti-1',
  operation_id: 'op-1',
  purpose: 'hetero-operation',
  sub: 'user-initiator',
  workspace_id: 'ws-team',
};

/**
 * Regression: a caller token acted as its user on every endpoint, so a run started by a
 * workspace owner could delete the workspace. It now holds HETERO_CALLER_SCOPES only.
 */
describe('a device run caller token is limited to HETERO_CALLER_SCOPES', () => {
  beforeEach(() => {
    authorizeCaller.mockReset();
    authorizeCaller.mockResolvedValue({ operationId: 'op-1', userId: 'user-initiator' });
    resolveOperation.mockReset();
    resolveOperation.mockResolvedValue({
      operationId: 'op-1',
      userId: 'user-initiator',
      workspaceId: 'ws-team',
    });
  });

  const caller = () => createCaller({ oidcAuth: callerToken, workspaceId: 'ws-team' } as any);

  it('reaches the work an agent does through lh', async () => {
    await expect(caller().acceptance.accept()).resolves.toBe('accepted');
    await expect(caller().document.updateDocument()).resolves.toBe('updated');
    await expect(caller().task.run()).resolves.toBe('started');
    await expect(caller().workspace.getById()).resolves.toBe('workspace');
  });

  /**
   * Regression: the guide sends device runs to `lh bot message`, `lh trace op` and
   * `lh agent run --device`, and the caller scopes refused all three.
   */
  it('reaches bot messages, traces and the device list, but no other device read', async () => {
    await expect(caller().botMessage.sendMessage()).resolves.toBe('sent');
    await expect(caller().agentTrace.listOperations()).resolves.toBe('traces');
    await expect(caller().device.listDevices()).resolves.toBe('devices');
    await expect(caller().device.browseDirectory()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  /**
   * Regression: `lh device wake` was refused, so a run could list a sleeping cloud device
   * but not start it before `lh device exec`. Other device writes stay closed.
   */
  it('wakes a cloud device, but makes no other device write', async () => {
    await expect(caller().device.wakeManagedDevice()).resolves.toBe('woken');
    await expect(caller().device.updateDevice()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('waking cloud devices'),
    });
  });

  /**
   * Regression: after workspace exec moved to per-device tickets, `lh device exec` from a
   * run was refused on the user's own workspace devices. The ticket is minted as the
   * run's caller, never as the machine; the workspace-wide connect token stays closed.
   */
  it('mints a device exec ticket as the caller, but not a workspace connect token', async () => {
    await expect(caller().device.mintDeviceExecToken()).resolves.toEqual({
      scope: null,
      userId: 'user-initiator',
    });
    await expect(caller().device.mintWorkspaceConnectToken()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('running commands on workspace devices'),
    });
  });

  /**
   * Regression: the guide sends device runs to `lh artboard`, and the caller scopes refused
   * every artboard route.
   */
  it('reaches artboards, publishing included', async () => {
    await expect(caller().artboard.list()).resolves.toBe('artboards');
    await expect(caller().artboard.create()).resolves.toBe('created');
    await expect(caller().artboard.publish()).resolves.toBe('published');
    await expect(caller().artboard.unpublish()).resolves.toBe('unpublished');
  });

  /**
   * Regression: a run without `acceptance:evidence` reached `verify.*` as its user,
   * skipping the own-round and evidence-only checks, so it could write verdicts
   * into the user's other verification rounds.
   */
  it('keeps verify on the run route, refused without the round capability', async () => {
    await expect(caller().verify.submitCheckEvidence()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(authorizeCaller).not.toHaveBeenCalled();

    const taskRun = createCaller({
      oidcAuth: {
        ...callerToken,
        capabilities: [...callerToken.capabilities, 'acceptance:evidence'],
      },
      workspaceId: 'ws-team',
    } as any);
    await expect(taskRun.verify.submitCheckEvidence()).resolves.toEqual({
      scope: 'op-1',
      userId: 'user-initiator',
    });
  });

  /**
   * Regression: a chat or Channel run published its own acceptance round as the caller, then
   * had every screenshot refused, leaving the round without evidence.
   */
  it('attaches evidence as the caller, and to its own round only for a Task run', async () => {
    await expect(caller().verify.uploadEvidence()).resolves.toEqual({
      scope: null,
      userId: 'user-initiator',
    });

    const taskRun = createCaller({
      oidcAuth: {
        ...callerToken,
        capabilities: [...callerToken.capabilities, 'acceptance:evidence'],
      },
      workspaceId: 'ws-team',
    } as any);
    await expect(taskRun.verify.uploadEvidence()).resolves.toEqual({
      scope: 'op-1',
      userId: 'user-initiator',
    });
  });

  /**
   * A local CLI run's `lh notify` keeps posting as its user; an external agent run's token
   * (`agent:notify` without `caller:act`) is bound to its own operation, which notify enforces.
   */
  it('posts a notify as the caller, or bound to its own run for an external agent', async () => {
    await expect(caller().agentNotify.notify()).resolves.toEqual({
      scope: null,
      userId: 'user-initiator',
    });

    const externalRun = createCaller({
      oidcAuth: { ...callerToken, capabilities: ['agent:notify'] },
      workspaceId: 'ws-team',
    } as any);
    await expect(externalRun.agentNotify.notify()).resolves.toEqual({
      scope: 'op-1',
      userId: 'user-initiator',
    });

    const neither = createCaller({
      oidcAuth: { ...callerToken, capabilities: ['hetero:ingest'] },
      workspaceId: 'ws-team',
    } as any);
    await expect(neither.agentNotify.notify()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  /**
   * Regression: a chat or Channel run probing `lh acceptance plan state` hit
   * `verify.getVerifyState` without `acceptance:evidence` and received a token refusal
   * instead of falling back to the caller (where it reads `null` for non-Task runs).
   */
  it('reads verify state as the caller, and stays bound to its own round for a Task run', async () => {
    await expect(caller().verify.getVerifyState()).resolves.toEqual({
      scope: null,
      userId: 'user-initiator',
    });

    const taskRun = createCaller({
      oidcAuth: {
        ...callerToken,
        capabilities: [...callerToken.capabilities, 'acceptance:evidence'],
      },
      workspaceId: 'ws-team',
    } as any);
    await expect(taskRun.verify.getVerifyState()).resolves.toEqual({
      scope: 'op-1',
      userId: 'user-initiator',
    });
  });

  /** Adding a route widens what a run may do as its user: update this list deliberately. */
  it('lets only the listed routes fall back to the caller', () => {
    expect([...HETERO_CALLER_FALLBACK_ROUTES].sort()).toEqual([
      'agentNotify.notify',
      'user.getUserState',
      'verify.getVerifyState',
      'verify.uploadEvidence',
    ]);
    for (const path of HETERO_CALLER_FALLBACK_ROUTES)
      expect(HETERO_OPERATION_ROUTE_CAPABILITIES.has(path)).toBe(true);
  });

  /**
   * Regression: a library upload was refused as a run attachment, and the CLI's
   * only way through was retrying with the machine's stored login.
   */
  it('files a library upload as the caller and any other upload as a run attachment', async () => {
    await expect(caller().file.createFile({ knowledgeBaseId: 'kb-1' })).resolves.toEqual({
      scope: null,
      userId: 'user-initiator',
    });
    await expect(caller().file.createFile({ parentId: 'folder-1' })).resolves.toEqual({
      scope: null,
      userId: 'user-initiator',
    });
    await expect(caller().file.createFile({ source: 'tool-result' })).resolves.toEqual({
      scope: 'op-1',
      userId: 'user-initiator',
    });
  });

  it('reads the user state as the caller unless the token holds the evidence capability', async () => {
    await expect(caller().user.getUserState()).resolves.toEqual({
      scope: null,
      userId: 'user-initiator',
    });
  });

  it('is refused on high-risk routes, with a message for the agent', async () => {
    await expect(caller().workspace.delete()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining("An agent run cannot access 'workspace.delete'"),
    });
    await expect(caller().apiKey.createApiKey()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('points a refused connector call to the card it may post instead', async () => {
    await expect(caller().connector.list()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('`lh mcp request <identifier>`'),
    });
    await expect(caller().workspace.delete()).rejects.toMatchObject({
      message: expect.not.stringContaining('lh mcp'),
    });
  });

  it('leaves a normal sign-in unrestricted', async () => {
    const session = createCaller({ oidcAuth: { sub: 'user-abc' } } as any);

    await expect(session.workspace.delete()).resolves.toBe('deleted');
  });

  /** `acceptance:*` is internal, so granting it to caller tokens opens nothing to API keys. */
  it('keeps acceptance closed to a restricted API key', async () => {
    const apiKey = createCaller({ apiKeyScopes: ['agent:write', 'knowledge:write'] } as any);

    await expect(apiKey.acceptance.accept()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('This API key cannot access'),
    });
  });
});
