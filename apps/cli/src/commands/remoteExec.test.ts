import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { executeRemoteDeviceCommand } from './remoteExec';

const { mockMintWorkspaceConnectToken, mockResolveToken, mockRunRemoteDeviceExec } = vi.hoisted(
  () => ({
    mockMintWorkspaceConnectToken: vi.fn(),
    mockResolveToken: vi.fn(),
    mockRunRemoteDeviceExec: vi.fn(),
  }),
);

vi.mock('../auth/resolveToken', () => ({ resolveToken: mockResolveToken }));
vi.mock('../device/execRelay', () => ({ runRemoteDeviceExec: mockRunRemoteDeviceExec }));
vi.mock('../device/register', () => ({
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
    mockRunRemoteDeviceExec.mockResolvedValue(0);
  });

  afterEach(() => {
    vi.clearAllMocks();
    exitSpy.mockRestore();
  });

  it('exchanges a personal login token for a workspace token on a workspace exec', async () => {
    mockMintWorkspaceConnectToken.mockResolvedValue({ token: 'ws-token', workspaceId: 'ws-1' });

    await run('ws-1');

    expect(mockMintWorkspaceConnectToken).toHaveBeenCalledWith(
      expect.objectContaining({ token: personalToken, tokenType: 'jwt' }),
      'ws-1',
    );
    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'ws-token', workspaceId: 'ws-1' }),
    );
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('exchanges an API key for a workspace token on a workspace exec', async () => {
    mockResolveToken.mockResolvedValue({
      serverUrl: 'https://app.test',
      token: 'sk-lh-key',
      tokenType: 'apiKey',
      userId: 'user-1',
    });
    mockMintWorkspaceConnectToken.mockResolvedValue({ token: 'ws-token', workspaceId: 'ws-1' });

    await run('ws-1');

    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'ws-token' }),
    );
  });

  it('uses a token that already carries the requested workspace claim as-is', async () => {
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

  it('re-mints when the token carries a different workspace claim', async () => {
    mockResolveToken.mockResolvedValue({
      serverUrl: 'https://app.test',
      token: jwt({ sub: 'ws-2', workspace_id: 'ws-2' }),
      tokenType: 'jwt',
      userId: 'ws-2',
    });
    mockMintWorkspaceConnectToken.mockResolvedValue({ token: 'ws-token', workspaceId: 'ws-1' });

    await run('ws-1');

    expect(mockMintWorkspaceConnectToken).toHaveBeenCalledWith(expect.anything(), 'ws-1');
    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'ws-token' }),
    );
  });

  it('keeps the personal token for a personal exec', async () => {
    await run();

    expect(mockMintWorkspaceConnectToken).not.toHaveBeenCalled();
    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({ token: personalToken, workspaceId: undefined }),
    );
  });

  it('exits 1 without opening a session when the workspace token exchange fails', async () => {
    mockMintWorkspaceConnectToken.mockRejectedValue(new Error('FORBIDDEN'));

    await run('ws-1');

    expect(mockRunRemoteDeviceExec).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
