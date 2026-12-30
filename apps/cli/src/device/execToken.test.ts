import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const register = vi.hoisted(() => ({
  getDeviceExecRequest: vi.fn(),
  mintDeviceExecToken: vi.fn(),
  mintWorkspaceConnectToken: vi.fn(),
  requestDeviceExec: vi.fn(),
}));

vi.mock('./register', () => register);
vi.mock('es-toolkit', () => ({
  delay: async (_ms: number, options?: { signal?: AbortSignal }) =>
    options?.signal?.throwIfAborted(),
}));

const { resolveExecToken } = await import('./execToken');

const auth = { serverUrl: 'https://x', token: 'login', tokenType: 'jwt' as const };
const target = { deviceId: 'dev-1', workspaceId: 'ws-1' };

/** A refusal the way tRPC surfaces it; built lazily so no rejection is left unhandled. */
const refuse = (message: string) => async () => {
  throw Object.assign(new Error(message), { data: { code: 'FORBIDDEN' } });
};
const NEEDS_APPROVAL =
  'Running commands on this device needs approval. Ask the device owner or a workspace owner to run `lh device grant`.';

describe('resolveExecToken', () => {
  const lines: string[] = [];
  const onStatus = (line: string) => lines.push(line);

  beforeEach(() => {
    vi.resetAllMocks();
    lines.length = 0;
  });

  it('mints a single-device exec token for a personal device', async () => {
    register.mintDeviceExecToken.mockResolvedValueOnce({ token: 'personal-exec' });
    expect(await resolveExecToken(auth, { deviceId: 'dev-1' })).toBe('personal-exec');
    expect(register.mintDeviceExecToken).toHaveBeenCalledWith(auth, undefined, 'dev-1');
  });

  it('falls back to the login token for personal exec against an older server', async () => {
    register.mintDeviceExecToken.mockRejectedValueOnce(
      Object.assign(new Error('An exec token is only needed for a workspace device.'), {
        data: { code: 'BAD_REQUEST' },
      }),
    );
    expect(await resolveExecToken(auth, { deviceId: 'dev-1' })).toBe('login');
  });

  it('asks for a new terminal ticket for the Go gateway', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ token: 'ticket' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const goTarget = { ...target, engine: 'go-v1' as const };
      expect(await resolveExecToken(auth, goTarget)).toBe('ticket');
      expect(await resolveExecToken(auth, goTarget)).toBe('ticket');
      const ids = fetchMock.mock.calls.map(([url, { body }]) => {
        expect(url).toBe('https://x/api/agent-runtime/v1/tickets/terminal');
        const { terminalId, ...rest } = JSON.parse(body as string);
        expect(rest).toEqual({ access: 'write', deviceId: 'dev-1' });
        return terminalId;
      });
      expect(new Set(ids).size).toBe(2);
      expect(register.mintDeviceExecToken).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe('for the Go gateway', () => {
    const goTarget = { ...target, engine: 'go-v1' as const };
    const refusal = (message?: string) =>
      Response.json({ error: 'FORBIDDEN', message }, { status: 403 });
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
    const terminals = () =>
      fetchMock.mock.calls.map(([, { body }]) => JSON.parse(body as string).terminalId);

    beforeEach(() => {
      fetchMock.mockReset();
      vi.stubGlobal('fetch', fetchMock);
      register.requestDeviceExec.mockResolvedValue({
        approver: { id: 'u-b', name: 'Bee' },
        requestId: 'req-1',
        status: 'pending',
      });
      register.getDeviceExecRequest.mockResolvedValue({ status: 'approved' });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('asks for approval, waits, and takes another ticket once approved', async () => {
      fetchMock
        .mockResolvedValueOnce(refusal(NEEDS_APPROVAL))
        .mockResolvedValueOnce(Response.json({ token: 'ticket' }));
      expect(await resolveExecToken(auth, goTarget, { command: 'ls -la', onStatus })).toBe(
        'ticket',
      );
      expect(register.requestDeviceExec).toHaveBeenCalledExactlyOnceWith(
        auth,
        'ws-1',
        'dev-1',
        'ls -la',
      );
      expect(lines.at(-1)).toContain('approved');
      expect(new Set(terminals()).size).toBe(2);
    });

    it('fails at once when waiting is off', async () => {
      fetchMock.mockResolvedValue(refusal(NEEDS_APPROVAL));
      await expect(resolveExecToken(auth, goTarget, { wait: false })).rejects.toThrow(
        'needs approval',
      );
      expect(register.requestDeviceExec).not.toHaveBeenCalled();
    });

    it('keeps every other refusal final, and falls back to no other token', async () => {
      for (const status of [403, 404, 503]) {
        fetchMock.mockResolvedValue(Response.json({ error: 'X' }, { status }));
        await expect(resolveExecToken(auth, goTarget, { onStatus })).rejects.toThrow(`(${status})`);
      }
      expect(register.requestDeviceExec).not.toHaveBeenCalled();
      expect(register.mintWorkspaceConnectToken).not.toHaveBeenCalled();
    });
  });

  it('asks for approval, waits, and mints once approved', async () => {
    register.mintDeviceExecToken
      .mockImplementationOnce(refuse(NEEDS_APPROVAL))
      .mockResolvedValueOnce({ token: 'exec' });
    register.requestDeviceExec.mockResolvedValue({
      approver: { id: 'u-b', name: 'Bee' },
      requestId: 'req-1',
      status: 'pending',
    });
    register.getDeviceExecRequest
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'approved' });

    expect(await resolveExecToken(auth, target, { command: 'ls -la', onStatus })).toBe('exec');
    expect(register.requestDeviceExec).toHaveBeenCalledWith(auth, 'ws-1', 'dev-1', 'ls -la');
    expect(lines[0]).toContain('Asked Bee');
    expect(lines.at(-1)).toContain('approved');
  });

  it('fails when the request is turned down', async () => {
    register.mintDeviceExecToken.mockImplementation(refuse(NEEDS_APPROVAL));
    register.requestDeviceExec.mockResolvedValue({
      approver: null,
      requestId: 'r',
      status: 'pending',
    });
    register.getDeviceExecRequest.mockResolvedValue({ status: 'rejected' });

    await expect(resolveExecToken(auth, target, { onStatus })).rejects.toThrow('turned down');
  });

  it('runs when a withdrawn request was replaced by a grant, and fails when it was not', async () => {
    register.mintDeviceExecToken
      .mockImplementationOnce(refuse(NEEDS_APPROVAL))
      .mockResolvedValueOnce({ token: 'exec' });
    register.requestDeviceExec.mockResolvedValue({
      approver: null,
      requestId: 'r',
      status: 'pending',
    });
    register.getDeviceExecRequest.mockResolvedValue({ status: 'withdrawn' });
    expect(await resolveExecToken(auth, target, { onStatus })).toBe('exec');

    register.mintDeviceExecToken.mockImplementation(refuse(NEEDS_APPROVAL));
    await expect(resolveExecToken(auth, target, { onStatus })).rejects.toThrow('withdrawn');
  });

  it('mints right away when the server says no request is needed any more', async () => {
    register.mintDeviceExecToken
      .mockImplementationOnce(refuse(NEEDS_APPROVAL))
      .mockResolvedValueOnce({ token: 'exec' });
    register.requestDeviceExec.mockResolvedValue({ status: 'approved' });

    expect(await resolveExecToken(auth, target, { onStatus })).toBe('exec');
    expect(register.getDeviceExecRequest).not.toHaveBeenCalled();
  });

  it('does not ask when waiting is off, and keeps other refusals final', async () => {
    register.mintDeviceExecToken.mockImplementation(refuse(NEEDS_APPROVAL));
    await expect(resolveExecToken(auth, target, { wait: false })).rejects.toThrow('needs approval');

    register.mintDeviceExecToken.mockImplementation(refuse('Only the enrolling member…'));
    await expect(resolveExecToken(auth, target, { onStatus })).rejects.toThrow('enrolling member');
    expect(register.requestDeviceExec).not.toHaveBeenCalled();
  });

  it('stops waiting for approval once its signal aborts', async () => {
    register.mintDeviceExecToken.mockImplementation(refuse(NEEDS_APPROVAL));
    register.requestDeviceExec.mockResolvedValue({
      approver: null,
      requestId: 'req-1',
      status: 'pending',
    });
    const controller = new AbortController();
    register.getDeviceExecRequest
      .mockImplementationOnce(async () => {
        controller.abort();
        return { status: 'pending' };
      })
      // Reached only when the abort is ignored; ends the loop instead of hanging the test.
      .mockResolvedValue({ status: 'rejected' });

    await expect(
      resolveExecToken(auth, target, { onStatus, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(register.getDeviceExecRequest).toHaveBeenCalledTimes(1);
    expect(register.mintDeviceExecToken).toHaveBeenCalledTimes(1);
  });
});
