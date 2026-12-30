// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

import { HIDDEN_BRAIN_DEVICE_ROLE, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { readTicket } from '@/server/modules/GoAgentRuntime/tickets.testHelper';

import { operateRouter } from './operate';

const mocks = vi.hoisted(() => ({
  closeTerminal: vi.fn(),
  personal: vi.fn(),
  workspace: vi.fn(),
  active: vi.fn(),
  grant: vi.fn(),
  createTerminalSession: vi.fn(),
  readTerminal: vi.fn(),
  resizeTerminal: vi.fn(),
  writeTerminal: vi.fn(),
}));

vi.mock('@/envs/auth', async (original) =>
  (await import('@/server/modules/GoAgentRuntime/tickets.testHelper')).signsTickets(
    await original(),
  ),
);
vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: undefined,
}));
vi.mock('@/business/server/deviceOperationAudit', () => ({
  recordDeviceOperation: vi.fn(),
}));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return {
    requireWorkspaceRole: () => mod.trpc.middleware(async (opts: any) => opts.next()),
    wsCompatProcedure: mod.trpc.procedure,
    wsProcedure: mod.trpc.procedure,
  };
});
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) => opts.next({ ctx: { ...opts.ctx, serverDB: {} } }),
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    findPersonalByDeviceId = mocks.personal;
    findWorkspaceDeviceById = mocks.workspace;
  },
  ManagedDeviceRegistrationConflictError: class extends Error {},
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));
vi.mock('@/database/models/deviceExecGrant', () => ({
  DeviceExecGrantModel: class {
    findActive = mocks.active;
  },
  resolveExecCallerContext: async () => ({}),
}));
vi.mock('@/server/services/goAgentRuntime/workspaceDevice', () => ({
  workspaceDeviceGrant: mocks.grant,
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    closeTerminal: mocks.closeTerminal,
    createTerminalSession: mocks.createTerminalSession,
    readTerminal: mocks.readTerminal,
    resizeTerminal: mocks.resizeTerminal,
    writeTerminal: mocks.writeTerminal,
  },
}));

const caller = () => operateRouter.createCaller({ userId: 'user-1' } as never);

const read = () => caller().readTerminal({ cursor: 0, deviceId: 'device-1', id: 'term-1' });

describe('terminal relay errors', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    '{"error":"DEVICE_NOT_FOUND","success":false}',
    '{"error":"DEVICE_OFFLINE","success":false}',
    'DEVICE_CHANNEL_UNAVAILABLE (HTTP 503)',
    '{"error":"NO_CAPABLE_CONNECTION","clientKinds":["cli"],"channels":["desktop"]}',
  ])('answers 412 with the gateway text when the device is unreachable: %s', async (reason) => {
    mocks.readTerminal.mockRejectedValue(new Error(reason));

    await expect(read()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: reason });
  });

  it.each([
    '{"error":"DEVICE_GATEWAY_ERROR","success":false}',
    'DEVICE_GATEWAY_UNREACHABLE: connect ECONNREFUSED',
    'DEVICE_RESPONSE_TIMEOUT: The operation was aborted due to timeout',
    'Device gateway is not configured on this deployment.',
  ])('answers 500 for gateway and timeout failures: %s', async (reason) => {
    mocks.readTerminal.mockRejectedValue(new Error(reason));

    await expect(read()).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: reason });
  });

  it('applies the same mapping when opening a shell', async () => {
    const reason = '{"error":"DEVICE_NOT_FOUND","success":false}';
    mocks.createTerminalSession.mockRejectedValue(new Error(reason));

    await expect(
      caller().createTerminalSession({ cols: 80, deviceId: 'device-1', rows: 24 }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: reason });
  });

  it('passes a successful read through', async () => {
    const result = { chunk: '', exited: false, nextCursor: 3 };
    mocks.readTerminal.mockResolvedValue(result);

    await expect(read()).resolves.toEqual(result);
  });
});

describe('Go terminal relay', () => {
  const deviceId = 'device-1';
  const session = { deviceId, id: 'pty_123', client: 'cli' } as const;
  const open = { cols: 80, rows: 24, deviceId } as const;
  const message = { chunk: '', exited: false, nextCursor: 9 };
  const created = { client: 'cli', cwd: '/virtual', id: session.id, pid: 42, shell: '/bin/sh' };
  const replies = new Map<string, unknown>([
    ['createTerminalSession', created],
    ['readTerminal', message],
    ['closeTerminal', { closed: true }],
  ]);
  const records: { path?: string; token?: string; body: string }[] = [];
  let origin = '';
  let status = 200;
  let override: unknown;
  const server = createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    records.push({ body: raw, path: req.url, token: req.headers.authorization });
    if (status === 307) res.setHeader('location', origin + '/other');
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify(override ?? { success: true, data: replies.get(JSON.parse(raw).method) }),
    );
  });
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const info = server.address();
    if (!info || typeof info === 'string') throw new Error('Expected a local test server.');
    origin = 'http://127.0.0.1:' + info.port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  beforeEach(() => {
    status = 200;
    override = undefined;
    records.length = 0;
    vi.clearAllMocks();
    for (const [key, value] of Object.entries({
      APP_URL: 'http://localhost:5000',
      DEVICE_GATEWAY_URL: '',
      AGENT_RUNTIME_DEVICE_GATEWAY_URL: origin,
      AGENT_RUNTIME_GATEWAY_URL: origin,
      AGENT_RUNTIME_WORKER_URL: origin,
      INTERNAL_RPC_PORT: '3313',
      INTERNAL_RPC_TOKENS: `agent-runtime=${'h'.repeat(32)}`,
      JWKS_KEY: 'configured',
      AGENT_RUNTIME_DEPLOYMENT_ID: 'test',
      AGENT_RUNTIME_SERVICE_TOKEN: randomBytes(32).toString('hex'),
      AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN: randomBytes(32).toString('hex'),
      AGENT_RUNTIME_DEVICE_GRANT_TOKEN: randomBytes(32).toString('hex'),
    }))
      vi.stubEnv(key, value);
    mocks.personal.mockResolvedValue({ deviceId, userId: 'user-1', workspaceId: null });
    mocks.workspace.mockResolvedValue({
      deviceId,
      userId: 'owner',
      workspaceId: 'team',
      visibility: 'public',
    });
    mocks.active.mockResolvedValue({ id: 'grant' });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  async function proof(index: number) {
    const { token, path, body } = records[index];
    expect(path).toBe('/agent-runtime/v1/terminal-rpc');
    expect(token).toMatch(/^Bearer /);
    const payload = await readTicket(token!.slice(7), 'agent-runtime-terminal-rpc');
    expect(payload.exp! - payload.iat!).toBe(30);
    expect(payload).toMatchObject({
      sub: 'user-1',
      device_id: deviceId,
      body_digest: createHash('sha256').update(body).digest('hex'),
      jti: expect.any(String),
    });
    return payload;
  }
  it('uses the device gateway for either engine when the deployment has one', async () => {
    vi.stubEnv('DEVICE_GATEWAY_URL', 'https://devices.test');
    mocks.readTerminal.mockResolvedValue(message);
    await expect(caller().readTerminal({ ...session, cursor: 0 })).resolves.toEqual(message);
    expect(mocks.readTerminal).toHaveBeenCalledOnce();
    expect(records).toHaveLength(0);
  });
  it('signs only the selected RPC bytes and never puts selectors inside device parameters', async () => {
    const api = caller();
    await expect(api.createTerminalSession({ ...open, cwd: '/virtual' })).resolves.toEqual(created);
    await expect(api.readTerminal({ ...session, cursor: 0 })).resolves.toEqual(message);
    await expect(api.writeTerminal({ ...session, data: 'DQo=' })).resolves.toBeUndefined();
    await expect(api.resizeTerminal({ ...session, cols: 90, rows: 30 })).resolves.toBeUndefined();
    await expect(api.closeTerminal(session)).resolves.toEqual({ closed: true });
    expect(records.map((r) => JSON.parse(r.body))).toEqual([
      { method: 'createTerminalSession', params: { cols: 80, rows: 24, cwd: '/virtual' } },
      { method: 'readTerminal', client: 'cli', params: { id: session.id, cursor: 0 } },
      { method: 'writeTerminal', client: 'cli', params: { id: session.id, data: 'DQo=' } },
      { method: 'resizeTerminal', client: 'cli', params: { id: session.id, cols: 90, rows: 30 } },
      { method: 'closeTerminal', client: 'cli', params: { id: session.id } },
    ]);
    const tokens = await Promise.all(records.map((_, i) => proof(i)));
    expect(new Set(tokens.map((t) => t.jti)).size).toBe(5);
    for (const t of tokens) {
      expect(t).not.toHaveProperty('device_owner_id');
      expect(t).not.toHaveProperty('device_grant_revision');
      expect(t).not.toHaveProperty('device_workspace_id');
    }
    expect(mocks.personal).toHaveBeenCalledTimes(5);
    expect(mocks.createTerminalSession).not.toHaveBeenCalled();
  });
  it('sends operations to the private address when devices use another one', async () => {
    vi.stubEnv('AGENT_RUNTIME_DEVICE_GATEWAY_URL', 'https://devices.invalid');
    vi.stubEnv('AGENT_RUNTIME_DEVICE_GATEWAY_INTERNAL_URL', origin);
    await expect(caller().readTerminal({ ...session, cursor: 0 })).resolves.toEqual(message);
    expect(records).toHaveLength(1);
  });
  it('never reaches a hidden Brain device', async () => {
    const hidden = {
      deviceId,
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      metadata: { role: HIDDEN_BRAIN_DEVICE_ROLE },
      userId: 'user-1',
    };
    mocks.personal.mockResolvedValue({ ...hidden, workspaceId: null });
    await expect(caller().createTerminalSession(open)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    mocks.workspace.mockResolvedValue({ ...hidden, workspaceId: 'team', visibility: 'public' });
    await expect(
      operateRouter
        .createCaller({ userId: 'user-1', workspaceId: 'team', workspaceRole: 'owner' } as never)
        .createTerminalSession(open),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(records).toHaveLength(0);
  });
  it('binds shared actions to the current owner and grant, checking every read after revocation', async () => {
    const member = (workspaceRole = 'member') =>
      operateRouter.createCaller({ userId: 'user-1', workspaceId: 'team', workspaceRole } as never);
    const read = (role?: string) => member(role).readTerminal({ ...session, cursor: 0 });
    const grant = { deviceOwnerId: 'owner', deviceGrantRevision: 'a'.repeat(64) };
    mocks.grant.mockResolvedValue(grant);
    await expect(read()).resolves.toEqual(message);
    expect(await proof(0)).toMatchObject({
      device_grant_revision: grant.deviceGrantRevision,
      device_owner_id: grant.deviceOwnerId,
      device_workspace_id: 'team',
    });
    // An approval of one command does not cover a shell.
    mocks.active.mockResolvedValueOnce({ id: 'grant', scope: 'once' });
    await expect(read()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    mocks.grant.mockResolvedValue({ ...grant, deviceOwnerId: 'other' });
    await expect(read()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    mocks.grant.mockResolvedValue(undefined);
    await expect(read()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    mocks.active.mockResolvedValue(undefined);
    await expect(read()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(read('viewer')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(records).toHaveLength(1);
    expect(mocks.readTerminal).not.toHaveBeenCalled();
  });
  it('requires enrollment and canonical input before sending', async () => {
    await expect(caller().writeTerminal({ ...session, data: 'not base64' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    await expect(caller().createTerminalSession({ ...open, cwd: '\0' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    await expect(
      caller().createTerminalSession({ ...open, cwd: '界'.repeat(1400) }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(caller().closeTerminal({ ...session, id: 'legacy' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    mocks.personal.mockResolvedValueOnce(undefined);
    await expect(caller().closeTerminal(session)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(records).toHaveLength(0);
    expect(mocks.closeTerminal).not.toHaveBeenCalled();
  });
  it.each([
    [401, 'FORBIDDEN'],
    [403, 'FORBIDDEN'],
    [409, 'CONFLICT'],
    [404, 'PRECONDITION_FAILED'],
    [405, 'PRECONDITION_FAILED'],
    [503, 'PRECONDITION_FAILED'],
    [307, 'INTERNAL_SERVER_ERROR'],
    [500, 'INTERNAL_SERVER_ERROR'],
  ] as const)(
    'does not replay, redirect or downgrade an unsuccessful write (%s)',
    async (s, code) => {
      status = s;
      await expect(caller().writeTerminal({ ...session, data: 'DQo=' })).rejects.toMatchObject({
        code,
      });
      expect(records).toHaveLength(1);
      expect(mocks.writeTerminal).not.toHaveBeenCalled();
    },
  );
  it('rejects untyped responses without displaying arbitrary gateway text', async () => {
    override = { success: true, data: { ...message, chunk: 'bad output' } };
    await expect(caller().readTerminal({ ...session, cursor: 0 })).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
    });
    override = { success: false, error: 'private output' };
    await expect(caller().readTerminal({ ...session, cursor: 0 })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: expect.not.stringContaining('private output'),
    });
  });
});
