// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { agents, topics } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiAgentRouter } from '../aiAgent';
import { cleanupTestUser, createTestUser } from './integration/setup';

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

const mocks = vi.hoisted(() => ({
  findOwnLiveRuns: vi.fn(),
  interruptOperation: vi.fn(),
  stopLoopTurn: vi.fn(),
}));

vi.mock('@/server/services/agentLoop/turn/stop', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  stopForUser: mocks.stopLoopTurn,
}));

vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: vi.fn().mockImplementation(function () {
    return { interruptOperation: mocks.interruptOperation };
  }),
}));
vi.mock('@/server/services/aiChat', () => ({
  AiChatService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('@/server/services/aiAgent/steerQueue/liveRuns', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  findOwnLiveRuns: mocks.findOwnLiveRuns,
}));

describe('aiAgentRouter.interruptTask — by topic', () => {
  let serverDB: LobeChatDatabase;
  let userId: string;
  let topicId: string;

  beforeEach(async () => {
    serverDB = await getTestDB();
    testDB = serverDB;
    userId = await createTestUser(serverDB);
    mocks.interruptOperation.mockReset();
    mocks.interruptOperation.mockResolvedValue(true);
    mocks.findOwnLiveRuns.mockReset();
    mocks.stopLoopTurn.mockReset();
    mocks.stopLoopTurn.mockResolvedValue({ success: true });

    const [agent] = await serverDB.insert(agents).values({ title: 'A', userId }).returning();
    const [topic] = await serverDB
      .insert(topics)
      .values({ agentId: agent.id, title: 'T', userId })
      .returning();
    topicId = topic.id;
  });

  afterEach(async () => {
    await cleanupTestUser(serverDB, userId);
    vi.clearAllMocks();
  });

  const caller = () => aiAgentRouter.createCaller({ jwtPayload: { userId }, userId } as any);

  it("stops every live run the caller owns on the topic's main line", async () => {
    mocks.findOwnLiveRuns.mockResolvedValue(['op-a', 'op-b']);

    const result = await caller().interruptTask({ topicId });

    expect(mocks.findOwnLiveRuns).toHaveBeenCalledWith(expect.anything(), {
      threadId: null,
      topicId,
      userId,
    });
    expect(mocks.interruptOperation).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ running: 2, stopped: 2, success: true });
  });

  it('reports nothing running as a successful no-op', async () => {
    mocks.findOwnLiveRuns.mockResolvedValue([]);

    expect(await caller().interruptTask({ topicId })).toMatchObject({
      running: 0,
      stopped: 0,
      success: true,
    });
    expect(mocks.interruptOperation).not.toHaveBeenCalled();
  });

  it('says so when a run could not be confirmed stopped', async () => {
    mocks.findOwnLiveRuns.mockResolvedValue(['op-a']);
    mocks.interruptOperation.mockResolvedValue(false);

    expect(await caller().interruptTask({ topicId })).toMatchObject({
      running: 1,
      stopped: 0,
      success: false,
    });
  });

  it('keeps stopping the remaining runs when a Go turn cannot be stopped', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.findOwnLiveRuns.mockResolvedValue([
      'op_1798459200000_agt_a_tpc_a_go_0123456789abcdef',
      'op-b',
      'op_1798459200000_agt_a_tpc_c_go_0123456789abcdef',
    ]);
    mocks.stopLoopTurn.mockRejectedValueOnce(new Error('worker unavailable'));

    expect(await caller().interruptTask({ topicId })).toMatchObject({
      running: 3,
      stopped: 2,
      success: false,
    });
    expect(mocks.stopLoopTurn).toHaveBeenCalledTimes(2);
    expect(mocks.interruptOperation).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('reports the error of a run it could not stop', async () => {
    mocks.findOwnLiveRuns.mockResolvedValue(['op-a', 'op-b']);
    mocks.interruptOperation.mockRejectedValueOnce(new Error('runtime unavailable'));

    await expect(caller().interruptTask({ topicId })).rejects.toThrow('runtime unavailable');
    expect(mocks.interruptOperation).toHaveBeenCalledTimes(1);
  });

  it('still requires one of thread, operation or topic', async () => {
    await expect(caller().interruptTask({} as any)).rejects.toThrow();
  });
});
