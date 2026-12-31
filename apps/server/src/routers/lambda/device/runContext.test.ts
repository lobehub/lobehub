// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createCallerFactory } from '@/libs/trpc/lambda';
import { trpc } from '@/libs/trpc/lambda/init';
import type * as InternalJwt from '@/libs/trpc/utils/internalJwt';

import { deviceRunContextRouter } from './runContext';

const mocks = vi.hoisted(() => ({
  active: vi.fn(),
  allowed: vi.fn(),
  find: vi.fn(),
  membership: vi.fn(),
  operable: vi.fn(),
  sign: vi.fn(),
  ticket: vi.fn(),
}));
vi.mock('./procedures', async () => ({
  deviceProcedure: (await import('@/libs/trpc/lambda/init')).trpc.procedure,
}));
vi.mock('./guards', () => ({
  assertDeviceExecAllowed: mocks.allowed,
  assertDeviceOperable: mocks.operable,
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    findOwnOperationById = mocks.find;
  },
}));
vi.mock('@/database/models/workspace', () => ({ hasActiveWorkspaceMembership: mocks.membership }));
vi.mock('@/server/services/managedDeviceCredential/run', () => ({
  issueHandCredentialTicket: mocks.ticket,
}));
vi.mock('@/libs/oidc-provider/access-control', () => ({ assertOIDCUserActive: mocks.active }));
vi.mock('@/libs/trpc/utils/internalJwt', async (importOriginal) => ({
  ...(await importOriginal<typeof InternalJwt>()),
  signHeteroOperationJWT: mocks.sign,
}));

const createCaller = createCallerFactory(trpc.router({ device: deviceRunContextRouter }));
const input = { deviceId: 'device-1', operationId: 'op-1', topicId: 'topic-1' };
const operation = {
  agentId: 'agent-1',
  id: 'op-1',
  metadata: {},
  model: 'model-1',
  provider: 'provider-1',
  status: 'running',
  topicId: 'topic-1',
  userId: 'user-1',
  workspaceId: null,
};
const sandbox = (overrides: Record<string, unknown> = {}) =>
  createCaller({
    oidcAuth: {
      device_exec_operation_id: 'op-1',
      device_exec_workspace_id: overrides.workspaceId ?? 'personal',
      exp: Math.floor(Date.now() / 1000) + 4 * 3600,
      purpose: 'cli-sandbox',
      sub: 'user-1',
    },
    serverDB: {},
    userId: 'user-1',
    ...overrides,
  } as never).device;
const runAuth = (overrides: Record<string, unknown> = {}) => ({
  aud: 'urn:lobehub:hetero-operation',
  capabilities: ['caller:act'],
  device_id: 'brain-device',
  exp: Math.floor(Date.now() / 1000) + 600,
  iat: Math.floor(Date.now() / 1000),
  iss: 'urn:lobehub:internal',
  jti: 'jti',
  operation_id: 'op-1',
  purpose: 'hetero-operation',
  sub: 'user-1',
  ...overrides,
});

describe('device.mintDeviceRunContext', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.find.mockResolvedValue(operation);
    mocks.active.mockResolvedValue(undefined);
    mocks.allowed.mockResolvedValue({});
    mocks.operable.mockResolvedValue({ deviceId: 'device-1' });
    mocks.membership.mockResolvedValue(true);
    mocks.sign.mockResolvedValue('delegated-run-token');
  });

  it('uses the canonical active operation and checks the device grant without consuming it', async () => {
    expect(await sandbox().mintDeviceRunContext(input)).toEqual({
      agentId: 'agent-1',
      deviceId: 'device-1',
      model: 'model-1',
      operationId: 'op-1',
      provider: 'provider-1',
      runToken: 'delegated-run-token',
      topicId: 'topic-1',
      workspaceId: '',
    });
    expect(mocks.allowed).toHaveBeenCalledWith(expect.anything(), 'device-1', {
      checked: { deviceId: 'device-1' },
      consume: false,
    });
    expect(mocks.sign).toHaveBeenCalledWith({
      capabilities: ['caller:act', 'work:write'],
      deviceId: 'device-1',
      expiresIn: '3600s',
      operationId: 'op-1',
      userId: 'user-1',
      workspaceId: undefined,
    });
  });

  it.each([
    { ...operation, status: 'done' },
    { ...operation, userId: 'other' },
    { ...operation, workspaceId: 'other' },
    { ...operation, metadata: { agentShareVisitor: { shareId: 'visitor' } } },
    { ...operation, topicId: 'other-topic' },
    undefined,
  ])('refuses a foreign, ended or visitor operation before signing', async (row) => {
    mocks.find.mockResolvedValue(row);
    await expect(sandbox().mintDeviceRunContext(input)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('fails closed for ordinary login, API key, or another operation token', async () => {
    const cases = [
      { oidcAuth: { sub: 'user-1' } },
      { oidcAuth: { device_exec_operation_id: 'other', purpose: 'cli-sandbox', sub: 'user-1' } },
      { oidcAuth: { purpose: 'cli-sandbox', sub: 'user-1' } },
      {
        oidcAuth: {
          device_exec_operation_id: 'op-1',
          device_exec_workspace_id: 'foreign',
          purpose: 'cli-sandbox',
          sub: 'user-1',
        },
      },
      { apiKeyScopes: ['*'] },
      { oidcAuth: runAuth({ operation_id: 'other' }) },
      { oidcAuth: runAuth({ capabilities: ['model:invoke'] }) },
    ];
    for (const override of cases)
      await expect(sandbox(override).mintDeviceRunContext(input)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('does not amplify caller capabilities or token lifetime', async () => {
    await sandbox({ oidcAuth: runAuth(), apiKeyScopes: ['device:exec'] }).mintDeviceRunContext(
      input,
    );
    const signed = mocks.sign.mock.calls[0][0];
    expect(signed.capabilities).toEqual(['caller:act']);
    expect(Number.parseInt(signed.expiresIn)).toBeLessThanOrEqual(600);
  });

  it('rejects a revoked workspace or device grant', async () => {
    mocks.find.mockResolvedValue({ ...operation, workspaceId: 'ws-1' });
    mocks.membership.mockResolvedValueOnce(false);
    await expect(
      sandbox({ workspaceId: 'ws-1' }).mintDeviceRunContext(input),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    mocks.allowed.mockRejectedValueOnce(new Error('needs approval'));
    await expect(sandbox({ workspaceId: 'ws-1' }).mintDeviceRunContext(input)).rejects.toThrow(
      'needs approval',
    );
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('rejects expired caller leases and a device permission denial', async () => {
    await expect(
      sandbox({
        oidcAuth: runAuth({ exp: Math.floor(Date.now() / 1000) - 5 }),
      }).mintDeviceRunContext(input),
    ).rejects.toThrow();
    mocks.operable.mockRejectedValueOnce(new Error('device denied'));
    await expect(sandbox().mintDeviceRunContext(input)).rejects.toThrow('device denied');
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('does not delegate into an unregistered personal device', async () => {
    mocks.operable.mockResolvedValue(undefined);
    await expect(sandbox().mintDeviceRunContext(input)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});

describe('device.mintHandCredentialTicket', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.active.mockResolvedValue(undefined);
    mocks.ticket.mockResolvedValue('ticket-1');
  });
  const mint = (ctx: Record<string, unknown>) =>
    sandbox(ctx).mintHandCredentialTicket({ deviceId: 'hand-1' });

  it('issues for the run its token names, in that workspace', async () => {
    expect(
      await mint({ oidcAuth: runAuth({ workspace_id: 'ws-1' }), workspaceId: 'ws-1' }),
    ).toEqual({ ticket: 'ticket-1' });
    expect(mocks.ticket).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      deviceId: 'hand-1',
      operationId: 'op-1',
      runWorkspaceId: 'ws-1',
      userId: 'user-1',
    });

    mocks.ticket.mockResolvedValue(undefined);
    expect(await mint({ oidcAuth: runAuth() })).toEqual({ ticket: null });
  });

  it.each([
    ["a person's login", { oidcAuth: { sub: 'user-1' } }],
    ['an API key', { apiKeyScopes: ['device:exec'], oidcAuth: undefined }],
    ['a sandbox sign-in', {}],
    ['a run that may not act as its caller', { oidcAuth: runAuth({ capabilities: [] }) }],
    ["another person's run", { oidcAuth: runAuth({ sub: 'user-2' }) }],
    ['a run of another workspace', { oidcAuth: runAuth(), workspaceId: 'ws-1' }],
  ])('refuses %s', async (_, ctx) => {
    await expect(mint(ctx)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.ticket).not.toHaveBeenCalled();
  });
});
