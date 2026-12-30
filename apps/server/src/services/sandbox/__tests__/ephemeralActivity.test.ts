import type { SandboxCallToolResult } from '@lobechat/builtin-tool-cloud-sandbox';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MarketService } from '@/server/services/market';

import { settledEphemeralSandboxStatus } from '../ephemeralFiles';
import { SandboxMiddlewareService } from '../service';
import type { SandboxProvider, SandboxServiceOptions } from '../types';

const redis = vi.hoisted(() => ({
  read: vi.fn(),
  recordAgentActivity: vi.fn(),
  recordAlive: vi.fn(),
  recordRecycled: vi.fn(),
}));

vi.mock('@/server/services/redis', () => ({ redisService: { ephemeralSandbox: redis } }));

const serviceWith = (
  result: SandboxCallToolResult,
  options: Partial<SandboxServiceOptions> = {},
) => {
  const callTool = vi.fn(async () => result);
  const provider = {
    callTool,
    capabilities: {
      backgroundCommands: true,
      exportFile: true,
      files: true,
      languages: ['python'],
      persistentSession: true,
      shell: true,
      skillScripts: true,
    },
    exportFileToUploadUrl: vi.fn(),
    kind: 'market',
  } satisfies SandboxProvider;

  return {
    callTool,
    service: new SandboxMiddlewareService(provider, {
      marketService: {} as MarketService,
      topicId: 'topic-1',
      userId: 'user-1',
      ...options,
    }),
  };
};

const ok: SandboxCallToolResult = { result: { stdout: '' }, success: true };

describe('SandboxMiddlewareService — temporary sandbox activity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("records the agent's use of its temporary sandbox", async () => {
    const { service } = serviceWith(ok);

    await service.callTool('writeLocalFile', { content: 'x', path: 'a.txt' });

    expect(redis.recordAgentActivity).toHaveBeenCalledWith('user-1', 'topic-1', {
      keepAliveUntil: undefined,
    });
    expect(redis.recordRecycled).not.toHaveBeenCalled();
  });

  it('records the keep-alive the execution plane grants a long-running agent launch', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    const { service } = serviceWith(ok);

    await service.callTool('runCommand', {
      background: true,
      command: 'cd /workspace && lh hetero exec --type claude-code',
    });

    expect(redis.recordAgentActivity).toHaveBeenCalledWith('user-1', 'topic-1', {
      keepAliveUntil: 1_800_000_000_000 + 4 * 60 * 60 * 1000,
    });
    vi.useRealTimers();
  });

  it('counts an agent call that landed in a new sandbox as the agent working there', async () => {
    const { service } = serviceWith({ ...ok, sessionExpiredAndRecreated: true });

    await service.callTool('runCommand', { command: 'ls' });

    expect(redis.recordAgentActivity).toHaveBeenCalledWith('user-1', 'topic-1', {
      keepAliveUntil: undefined,
    });
    expect(redis.recordRecycled).not.toHaveBeenCalled();
  });

  describe("a call that fails because the agent's files are gone", () => {
    const missing: SandboxCallToolResult = {
      error: { message: 'File not found: /work/kit/gen.py' },
      result: null,
      sessionExpiredAndRecreated: false,
      success: false,
    };
    const edit = (result: SandboxCallToolResult, options?: Partial<SandboxServiceOptions>) =>
      serviceWith(result, options).service.callTool('editLocalFile', { path: '/work/kit/gen.py' });
    const longAgo = Date.now() - 60 * 60 * 1000;

    // Production: a new reply edited a file the last one wrote, got "File not
    // found", and spent 954 steps looking for the directory.
    it('says the sandbox was recycled when it sat idle past its window', async () => {
      redis.read.mockResolvedValue({ activeAt: longAgo, aliveAt: longAgo });

      expect(await edit(missing)).toMatchObject({
        sessionExpiredAndRecreated: true,
        success: false,
      });
    });

    it.each([
      ['the sandbox was in use a moment ago', { activeAt: Date.now() }],
      ['the conversation never used one', null],
      ['there is no record', undefined],
    ])('leaves the failure alone when %s', async (_, activity) => {
      redis.read.mockResolvedValue(activity);

      expect(await edit(missing)).toEqual(missing);
    });

    it('trusts the execution plane on calls that succeed', async () => {
      redis.read.mockResolvedValue({ activeAt: longAgo });

      expect(await edit(ok)).toEqual(ok);
    });

    it('does not ask about a folder on the drive, whose files stay', async () => {
      expect(await edit(missing, { sandboxMode: 'persistent' })).toEqual(missing);
      expect(redis.read).not.toHaveBeenCalled();
    });
  });

  it("marks the agent's files gone when a viewer finds the session recreated", async () => {
    const { service } = serviceWith(
      { ...ok, sessionExpiredAndRecreated: true },
      { activity: 'viewer' },
    );

    await service.callTool('readLocalFile', { path: 'notes.md' });

    expect(redis.recordRecycled).toHaveBeenCalledWith('user-1', 'topic-1');
    expect(redis.recordAgentActivity).not.toHaveBeenCalled();
  });

  it('marks the files gone when a viewer read failed in a recreated session', async () => {
    // The agent's file is not in the new, empty sandbox, so the read fails.
    const { service } = serviceWith(
      {
        error: { message: 'ENOENT' },
        result: null,
        sessionExpiredAndRecreated: true,
        success: false,
      },
      { activity: 'viewer' },
    );

    await service.callTool('readLocalFile', { path: 'notes.md' });

    expect(redis.recordRecycled).toHaveBeenCalledWith('user-1', 'topic-1');
  });

  it('only marks the sandbox alive for a viewer that reached it', async () => {
    const { service } = serviceWith(ok, { activity: 'viewer' });

    await service.callTool('readLocalFile', { path: 'notes.md' });

    expect(redis.recordAlive).toHaveBeenCalledWith('user-1', 'topic-1');
    expect(redis.recordAgentActivity).not.toHaveBeenCalled();
  });

  it('records nothing for a folder on the drive', async () => {
    await serviceWith(ok, { sandboxMode: 'drive' }).service.callTool('runCommand', {
      command: 'ls',
    });
    await serviceWith(ok, { activity: 'viewer', sandboxMode: 'drive' }).service.callTool(
      'readLocalFile',
      { path: 'a.md' },
    );

    expect(redis.recordAgentActivity).not.toHaveBeenCalled();
    expect(redis.recordAlive).not.toHaveBeenCalled();
  });

  it('marks the sandbox in use before a long first call runs, not after', async () => {
    const order: string[] = [];
    redis.recordAgentActivity.mockImplementationOnce(async () => {
      order.push('recorded');
    });
    const { callTool, service } = serviceWith(ok);
    callTool.mockImplementationOnce(async () => {
      order.push('tool ran');
      return ok;
    });

    await service.callTool('runCommand', { command: 'npm install' });

    expect(order).toEqual(['recorded', 'tool ran']);
  });

  it('keeps Files eligible for listing during a long call and expires it five minutes after completion', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    const activity = { activeAt: 0, aliveAt: 0 };
    redis.recordAgentActivity.mockImplementation(async () => {
      activity.activeAt = Date.now();
    });
    redis.recordAlive.mockImplementation(async () => {
      activity.aliveAt = Date.now();
    });
    const { callTool, service } = serviceWith(ok);
    const build = Promise.withResolvers<typeof ok>();
    callTool.mockReturnValueOnce(build.promise);
    const call = service.callTool('runCommand', { command: 'npm run build' });

    try {
      await vi.advanceTimersByTimeAsync(13 * 60_000);
      expect(settledEphemeralSandboxStatus(activity)).toBeUndefined();
      build.resolve(ok);
      await call;
      await vi.advanceTimersByTimeAsync(299_999);
      expect(settledEphemeralSandboxStatus(activity)).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(settledEphemeralSandboxStatus(activity)).toBe('expired');
    } finally {
      build.resolve(ok);
      await call;
      redis.recordAgentActivity.mockReset();
      redis.recordAlive.mockReset();
      vi.useRealTimers();
    }
  });

  const exportingService = (
    exported: { error?: { message: string }; success: boolean },
    options: Partial<SandboxServiceOptions> = {},
  ) => {
    const { service } = serviceWith(ok, {
      fileService: {
        createFileRecord: vi.fn(async () => ({ fileId: 'file-1', url: 'https://files/x' })),
        createPreSignedUpload: vi.fn(async () => ({ headers: {}, url: 'https://upload' })),
        getFileMetadata: vi.fn(async () => ({ contentLength: 10, contentType: 'image/png' })),
      } as unknown as SandboxServiceOptions['fileService'],
      ...options,
    });
    const provider = (service as unknown as { provider: { exportFileToUploadUrl: any } }).provider;
    provider.exportFileToUploadUrl.mockResolvedValue(exported);
    return service;
  };

  it('marks the sandbox alive when a viewer downloads a file from it', async () => {
    const service = exportingService({ success: true }, { activity: 'viewer' });

    await service.exportAndUploadFile('out/report.md', 'report.md');

    expect(redis.recordAlive).toHaveBeenCalledWith('user-1', 'topic-1');
  });

  it('counts an export by the agent as the agent working there', async () => {
    const service = exportingService({ success: true });

    await service.exportAndUploadFile('out/report.md', 'report.md');

    expect(redis.recordAgentActivity).toHaveBeenCalledWith('user-1', 'topic-1', {
      keepAliveUntil: undefined,
    });
  });

  it('marks the sandbox alive when a viewer previews an image exported from it', async () => {
    const service = exportingService({ success: true }, { activity: 'viewer' });

    await service.callTool('readLocalFile', { path: 'chart.png' });

    expect(redis.recordAlive).toHaveBeenCalledWith('user-1', 'topic-1');
  });

  it('does not mark the sandbox alive when an export could not read the file', async () => {
    const service = exportingService(
      { error: { message: 'No such file' }, success: false },
      { activity: 'viewer' },
    );

    await service.callTool('readLocalFile', { path: 'chart.png' });
    await service.exportAndUploadFile('out/report.md', 'report.md');

    expect(redis.recordAlive).not.toHaveBeenCalled();
  });

  it('still counts a failed agent call as the agent working there', async () => {
    await serviceWith({ error: { message: 'x' }, result: null, success: false }).service.callTool(
      'runCommand',
      { command: 'false' },
    );

    expect(redis.recordAgentActivity).toHaveBeenCalledWith('user-1', 'topic-1', {
      keepAliveUntil: undefined,
    });
  });

  it('never fails the call when recording does', async () => {
    redis.recordAgentActivity.mockRejectedValueOnce(new Error('redis down'));
    const { service } = serviceWith(ok);

    await expect(service.callTool('runCommand', { command: 'ls' })).resolves.toMatchObject({
      success: true,
    });
  });

  it('does not prepare the sandbox for work on a viewer read', async () => {
    const { callTool, service } = serviceWith(ok, {
      activity: 'viewer',
      sandboxInitialization: {
        environmentId: 'env-1',
        name: 'Hello',
        sources: [{ url: 'https://github.com/octocat/Hello-World' }],
      },
    });

    await service.callTool('runCommand', { command: 'ls' });

    expect(callTool).toHaveBeenCalledTimes(1);
    expect(callTool).toHaveBeenCalledWith('runCommand', { command: 'ls' });
  });

  it('still prepares a folder on the drive on a viewer read, as before', async () => {
    const { callTool, service } = serviceWith(ok, {
      activity: 'viewer',
      sandboxInitialization: {
        environmentId: 'env-1',
        name: 'Hello',
        sources: [{ url: 'https://github.com/octocat/Hello-World' }],
      },
      sandboxMode: 'drive',
    });

    await service.callTool('runCommand', { command: 'ls' });

    expect(callTool).toHaveBeenCalledTimes(2);
    const [, firstParams] = callTool.mock.calls[0] as unknown as [string, { command: string }];
    expect(firstParams.command).toContain('git clone');
  });

  it('finishes the record before the call returns, so a request ending here keeps it', async () => {
    let written = false;
    redis.recordAgentActivity.mockImplementationOnce(
      () => new Promise<void>((resolve) => setTimeout(() => ((written = true), resolve()), 20)),
    );
    const { service } = serviceWith(ok);

    await service.callTool('runCommand', { command: 'ls' });

    expect(written).toBe(true);
  });

  it('never holds a tool call more than a second on a slow record', async () => {
    vi.useFakeTimers();
    redis.recordAgentActivity.mockImplementationOnce(() => new Promise<void>(() => {}));
    const { service } = serviceWith(ok);

    const call = service.callTool('runCommand', { command: 'ls' });
    await vi.advanceTimersByTimeAsync(1000);

    await expect(call).resolves.toMatchObject({ success: true });
    vi.useRealTimers();
  });
});
