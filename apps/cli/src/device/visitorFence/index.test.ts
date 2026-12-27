import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as DirectoriesModule from './directories';
import { VISITOR_FENCE_UNSUPPORTED, VisitorFenceManager } from './index';

const mocks = vi.hoisted(() => ({
  full: false,
  probe: vi.fn(),
  removeVisitorDirectory: vi.fn(),
  sessions: [] as any[],
}));

vi.mock('./egressProxy', () => ({
  startEgressProxy: async () => ({ close: vi.fn(), port: 40_000 }),
}));
vi.mock('./directories', async (importOriginal) => ({
  ...(await importOriginal<typeof DirectoriesModule>()),
  ensureVisitorRoot: async (fence: any) => `/home/${fence.agentId}/${fence.visitorUserId}`,
  removeVisitorDirectory: mocks.removeVisitorDirectory,
  listVisitorDirectories: async () => ({ directories: [], limitBytes: 1 }),
  resolveSharedPaths: async (paths: string[]) => {
    if (paths.includes('/')) throw new Error('cannot be shared');
    return paths;
  },
}));
vi.mock('./fence', () => ({
  FULL_SESSION_NOTE: 'This visitor directory is full',
  probeVisitorFence: mocks.probe,
  VisitorFenceSession: class {
    busy = false;
    closed = false;
    full = mocks.full;
    isFull = async () => this.full;
    lastUsedAt = Date.now();
    sharedKey: string;
    call = vi.fn(async () => ({ content: 'ran', success: true }));
    constructor(readonly options: any) {
      this.sharedKey = JSON.stringify(options.sharedPaths);
      mocks.sessions.push(this);
    }
    close = vi.fn(async () => {
      this.closed = true;
      this.options.onExit();
    });
  },
}));

const fence = (overrides = {}) => ({
  agentId: 'agt_1',
  sharedPaths: ['/data'],
  visitorUserId: 'user_1',
  ...overrides,
});
const call = (overrides = {}, apiName = 'runCommand') =>
  JSON.stringify({ apiName, arguments: '{"command":"id"}', fence: fence(overrides) });

let manager: VisitorFenceManager;
beforeEach(() => {
  mocks.full = false;
  mocks.sessions.length = 0;
  mocks.removeVisitorDirectory.mockReset();
  mocks.probe.mockResolvedValue(true);
  manager = new VisitorFenceManager();
});
afterEach(() => manager.closeAll());

describe('VisitorFenceManager', () => {
  it('refuses every call on a machine that cannot hold the fence', async () => {
    mocks.probe.mockResolvedValue(false);

    await expect(manager.executeTool(call())).rejects.toThrow(VISITOR_FENCE_UNSUPPORTED);
    expect(mocks.sessions).toHaveLength(0);
  });

  it('refuses a call that names no visitor', async () => {
    await expect(
      manager.executeTool(JSON.stringify({ apiName: 'runCommand', arguments: '{}' })),
    ).rejects.toThrow('Invalid visitor fence');
    await expect(manager.executeTool(call({ sharedPaths: [1] }))).rejects.toThrow('Invalid');
  });

  it('keeps one session per visitor and Agent, concurrent first calls included', async () => {
    await Promise.all([manager.executeTool(call()), manager.executeTool(call())]);
    await manager.executeTool(call({ visitorUserId: 'user_2' }));
    await manager.executeTool(call({ agentId: 'agt_2' }));

    expect(mocks.sessions.map((session) => session.options.root)).toEqual([
      '/home/agt_1/user_1',
      '/home/agt_1/user_2',
      '/home/agt_2/user_1',
    ]);
  });

  it('ends the session when the owner changes what is shared', async () => {
    await manager.executeTool(call());
    await manager.executeTool(call({ sharedPaths: [] }));

    expect(mocks.sessions[0].close).toHaveBeenCalled();
    expect(mocks.sessions[1].options.sharedPaths).toEqual([]);
  });

  it('writes nothing more into a full directory, but still runs a delete', async () => {
    mocks.full = true;

    await expect(manager.executeTool(call({}, 'writeFile'))).rejects.toThrow('full');
    await expect(manager.executeTool(call())).resolves.toMatchObject({ content: 'ran' });
  });

  it('measures a full directory again on the next call, and keeps one with space', async () => {
    await manager.executeTool(call());
    await manager.executeTool(call());
    expect(mocks.sessions).toHaveLength(1);

    mocks.sessions[0].full = true;
    await manager.executeTool(call({}, 'writeFile'));
    expect(mocks.sessions.map((session) => session.closed)).toEqual([true, false]);

    // What still runs there is not cut off by it.
    Object.assign(mocks.sessions[1], { busy: true, full: true });
    await expect(manager.executeTool(call({}, 'writeFile'))).rejects.toThrow('full');
    expect(mocks.sessions).toHaveLength(2);
  });

  it('serves no more visitors at once than it may, however they arrive', async () => {
    const visitors = Array.from({ length: 14 }, (_, index) => `user_${index}`);
    const busy = visitors.map((visitorUserId) => manager.executeTool(call({ visitorUserId })));
    const answers = await Promise.allSettled(busy);

    expect(mocks.sessions.filter((session) => !session.closed).length).toBeLessThanOrEqual(12);
    expect(answers.some(({ status }) => status === 'fulfilled')).toBe(true);
  });

  it('gives the place of one idle visitor to one other', async () => {
    const visit = (index: number) => manager.executeTool(call({ visitorUserId: `user_${index}` }));
    for (let index = 0; index < 12; index++) await visit(index);
    for (const session of mocks.sessions.slice(1)) session.busy = true;
    // A process takes a moment to end, and holds its place until then.
    const end = mocks.sessions[0].close;
    mocks.sessions[0].close = async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      await end();
    };

    const answers = await Promise.allSettled([visit(12), visit(13)]);
    expect(answers.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(mocks.sessions.filter((session) => !session.closed)).toHaveLength(12);
  });

  it("ends every visitor of the Agent, and no other Agent's, when the owner takes access back", async () => {
    await manager.executeTool(call());
    await manager.executeTool(call({ visitorUserId: 'user_2' }));
    await manager.executeTool(call({ agentId: 'agt_10' }));

    await manager.endSessions({ agentId: 'agt_1' });
    expect(mocks.sessions.map((session) => session.closed)).toEqual([true, true, false]);
  });

  it('runs only the RPCs a visitor may make', async () => {
    await manager.executeRpc({ fence: fence(), method: 'prepareSkillDirectory', params: {} });
    await expect(
      manager.executeRpc({ fence: fence(), method: 'installAgentCredential', params: {} }),
    ).rejects.toThrow('cannot call');
  });

  it('makes room by ending the longest idle visitor, never a busy one', async () => {
    for (let index = 0; index < 12; index++)
      await manager.executeTool(call({ visitorUserId: `v${index}` }));
    mocks.sessions.forEach((session, index) => {
      session.lastUsedAt = index;
      session.busy = index === 0;
    });
    await manager.executeTool(call({ visitorUserId: 'v12' }));
    expect(mocks.sessions[0].closed).toBe(false);
    expect(mocks.sessions[1].closed).toBe(true);

    for (const session of mocks.sessions) session.busy = true;
    await expect(manager.executeTool(call({ visitorUserId: 'v13' }))).rejects.toThrow('busy');
  });

  it('tells the owner which shared directories it refuses and whether it can isolate at all', async () => {
    await expect(
      manager.list({ agentId: 'agt_1', sharedPaths: ['/data', '/'] }),
    ).resolves.toMatchObject({ refusedPaths: ['/'], supported: true });

    mocks.probe.mockResolvedValue(false);
    await expect(new VisitorFenceManager().list({ agentId: 'agt_1' })).resolves.toMatchObject({
      refusedPaths: [],
      supported: false,
    });
  });

  it('ends the visitor before deleting their directory', async () => {
    await manager.executeTool(call());
    mocks.removeVisitorDirectory.mockImplementation(async () => {
      expect(mocks.sessions[0].closed).toBe(true);
    });
    await manager.clear({ agentId: 'agt_1', visitorUserId: 'user_1' });

    expect(mocks.removeVisitorDirectory).toHaveBeenCalledOnce();
  });
});
