import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { executeRemoteDeviceCommand } from './remoteExec';

const {
  mockMintDeviceExecToken,
  mockMintWorkspaceConnectToken,
  mockResolveToken,
  mockRunRemoteDeviceExec,
} = vi.hoisted(() => ({
  mockMintDeviceExecToken: vi.fn(),
  mockMintWorkspaceConnectToken: vi.fn(),
  mockResolveToken: vi.fn(),
  mockRunRemoteDeviceExec: vi.fn(),
}));

vi.mock('../auth/resolveToken', () => ({ resolveToken: mockResolveToken }));
vi.mock('../device/execRelay', () => ({ runRemoteDeviceExec: mockRunRemoteDeviceExec }));
vi.mock('../device/register', () => ({
  mintDeviceExecToken: mockMintDeviceExecToken,
  mintWorkspaceConnectToken: mockMintWorkspaceConnectToken,
}));
vi.mock('../device/gatewayEndpoint', () => ({
  describeDeviceGatewayFailure: vi.fn(),
  resolveCliDeviceGateway: vi.fn().mockResolvedValue({
    endpoint: { url: 'https://device-gateway.test' },
    ok: true,
  }),
}));
vi.mock('../utils/logger', () => ({ log: { error: vi.fn() } }));

/** Unsigned JWT with the given claims; the CLI only decodes, never verifies. */
const jwt = (claims: Record<string, unknown>) =>
  [
    Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url'),
    Buffer.from(JSON.stringify(claims)).toString('base64url'),
    'sig',
  ].join('.');

const personalToken = jwt({ aud: 'urn:lobehub:chat', sub: 'user-1' });

/** A tRPC failure as the client surfaces it. */
const trpcError = (code: string, message: string) =>
  Object.assign(new Error(message), { data: { code } });

/** What a server older than `device.mintDeviceExecToken` answers. */
const missingProcedure = () =>
  trpcError('NOT_FOUND', 'No "mutation"-procedure on path "device.mintDeviceExecToken"');

const run = (workspaceId?: string) =>
  executeRemoteDeviceCommand({
    argv: ['uname', '-s'],
    deviceId: 'device-1',
    env: {},
    workspaceId,
  });

describe('executeRemoteDeviceCommand', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    mockResolveToken.mockResolvedValue({
      serverUrl: 'https://app.test',
      token: personalToken,
      tokenType: 'jwt',
      userId: 'user-1',
    });
    mockMintDeviceExecToken.mockResolvedValue({ token: 'exec-token' });
    mockRunRemoteDeviceExec.mockResolvedValue(0);
  });

  afterEach(() => {
    vi.clearAllMocks();
    exitSpy.mockRestore();
  });

  it('opens a workspace exec with a token bound to the device', async () => {
    await run('ws-1');

    expect(mockMintDeviceExecToken).toHaveBeenCalledWith(
      expect.objectContaining({ token: personalToken, tokenType: 'jwt' }),
      'ws-1',
      'device-1',
    );
    expect(mockMintWorkspaceConnectToken).not.toHaveBeenCalled();
    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'device-1', token: 'exec-token', workspaceId: 'ws-1' }),
    );
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('mints the device token with an API key too', async () => {
    mockResolveToken.mockResolvedValue({
      serverUrl: 'https://app.test',
      token: 'sk-lh-key',
      tokenType: 'apiKey',
      userId: 'user-1',
    });

    await run('ws-1');

    expect(mockMintDeviceExecToken).toHaveBeenCalledWith(
      expect.objectContaining({ tokenType: 'apiKey' }),
      'ws-1',
      'device-1',
    );
    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'exec-token' }),
    );
  });

  it('mints the device token even when the login token carries the workspace claim', async () => {
    mockResolveToken.mockResolvedValue({
      serverUrl: 'https://app.test',
      token: jwt({ sub: 'user-1', workspace_id: 'ws-1' }),
      tokenType: 'jwt',
      userId: 'user-1',
    });

    await run('ws-1');

    expect(mockMintDeviceExecToken).toHaveBeenCalledWith(expect.anything(), 'ws-1', 'device-1');
    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'exec-token' }),
    );
  });

  it('exits 1 without opening a session when the server refuses the device', async () => {
    mockMintDeviceExecToken.mockRejectedValue(
      trpcError(
        'FORBIDDEN',
        'Only the enrolling member or a workspace owner can run a command on this private device.',
      ),
    );

    await run('ws-1');

    expect(mockMintWorkspaceConnectToken).not.toHaveBeenCalled();
    expect(mockRunRemoteDeviceExec).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('does not fall back when the device is unknown to the workspace', async () => {
    mockMintDeviceExecToken.mockRejectedValue(
      trpcError('NOT_FOUND', 'Workspace device not found.'),
    );

    await run('ws-1');

    expect(mockMintWorkspaceConnectToken).not.toHaveBeenCalled();
    expect(mockRunRemoteDeviceExec).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  describe('against a server without device exec tokens', () => {
    beforeEach(() => {
      mockMintDeviceExecToken.mockRejectedValue(missingProcedure());
    });

    it('falls back to a workspace token', async () => {
      mockMintWorkspaceConnectToken.mockResolvedValue({ token: 'ws-token', workspaceId: 'ws-1' });

      await run('ws-1');

      expect(mockMintWorkspaceConnectToken).toHaveBeenCalledWith(expect.anything(), 'ws-1');
      expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
        expect.objectContaining({ token: 'ws-token' }),
      );
      expect(exitSpy).toHaveBeenCalledWith(0);
    });

    it('uses a token that already carries the workspace claim as-is', async () => {
      const workspaceToken = jwt({ sub: 'ws-1', workspace_id: 'ws-1' });
      mockResolveToken.mockResolvedValue({
        serverUrl: 'https://app.test',
        token: workspaceToken,
        tokenType: 'jwt',
        userId: 'ws-1',
      });

      await run('ws-1');

      expect(mockMintWorkspaceConnectToken).not.toHaveBeenCalled();
      expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
        expect.objectContaining({ token: workspaceToken }),
      );
    });

    it('exits 1 when the workspace token exchange fails too', async () => {
      mockMintWorkspaceConnectToken.mockRejectedValue(new Error('FORBIDDEN'));

      await run('ws-1');

      expect(mockRunRemoteDeviceExec).not.toHaveBeenCalled();
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  it('mints a single-device exec token for a personal exec and supports cross-workspace direct exec', async () => {
    await run();

    expect(mockMintDeviceExecToken).toHaveBeenCalledWith(
      expect.objectContaining({ token: personalToken, tokenType: 'jwt' }),
      undefined,
      'device-1',
    );
    expect(mockMintWorkspaceConnectToken).not.toHaveBeenCalled();
    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'exec-token', workspaceId: undefined }),
    );

    mockMintDeviceExecToken.mockResolvedValueOnce({
      token: jwt({
        device_id: 'device-1',
        purpose: 'device-exec',
        sub: 'user-1',
        workspace_id: 'ws-9',
      }),
      workspaceId: 'ws-9',
    });
    await run();
    expect(mockRunRemoteDeviceExec).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspaceId: 'ws-9' }),
    );
  });

  it('falls back to the personal login token against an older server that rejects personal exec minting', async () => {
    mockMintDeviceExecToken.mockRejectedValueOnce(
      trpcError('BAD_REQUEST', 'An exec token is only needed for a workspace device.'),
    );

    await run();

    expect(mockMintWorkspaceConnectToken).not.toHaveBeenCalled();
    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({ token: personalToken, workspaceId: undefined }),
    );
  });

  it('forwards explicit timeoutMs to remote exec', async () => {
    await executeRemoteDeviceCommand({
      argv: ['sleep', '1'],
      deviceId: 'device-1',
      env: {},
      timeoutMs: 30_000,
    });

    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'device-1', timeoutMs: 30_000 }),
    );
    expect(exitSpy).toHaveBeenCalledWith(0);
  });
});
