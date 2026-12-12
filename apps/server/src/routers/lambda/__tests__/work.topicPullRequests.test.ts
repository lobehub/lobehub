// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertCanUseTopicTargets: vi.fn(),
  createConversationViewFilter: vi.fn(),
  linkTopicPullRequest: vi.fn(async () => true),
  listTopicsByPullRequest: vi.fn(),
  setTopicPullRequestDismissed: vi.fn(async () => true),
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));
// Let the RBAC gate through: this file is about the conversation access guard.
vi.mock('@/business/server/trpc-middlewares/rbacPermission', () => ({
  withScopedPermission: () => (opts: { next: () => unknown }) => opts.next(),
}));
vi.mock('../_helpers/conversationResourceGuard', async (importOriginal) => ({
  // The pure ref builder stays real; only the DB-backed guards are mocked.
  topicViewRef: (await importOriginal<any>()).topicViewRef,
  assertCanUseTopicTargets: mocks.assertCanUseTopicTargets,
  createConversationViewFilter: mocks.createConversationViewFilter,
}));
const Model = vi.fn(function () {
  return {};
});
vi.mock('@/database/models/message', () => ({ MessageModel: Model }));
vi.mock('@/database/models/work', () => ({
  WorkModel: vi.fn(function () {
    return { listTopicsByPullRequest: mocks.listTopicsByPullRequest };
  }),
}));
vi.mock('@/database/models/topic', () => ({ TopicModel: Model }));
vi.mock('@/server/services/workRegistration', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  linkTopicPullRequest: mocks.linkTopicPullRequest,
  setTopicPullRequestDismissed: mocks.setTopicPullRequestDismissed,
}));

const { workRouter } = await import('../work');

const caller = () =>
  workRouter.createCaller({ serverDB: {}, userId: 'user-1', workspaceId: 'ws-1' } as any);

describe('workRouter — topic PR links honour conversation access', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createConversationViewFilter.mockReset().mockResolvedValue(() => true);
  });

  it('refuses to link or remove a PR on a topic the caller cannot use', async () => {
    mocks.assertCanUseTopicTargets.mockRejectedValue(new Error('FORBIDDEN'));

    await expect(
      caller().linkTopicPullRequest({
        source: 'manual',
        topicId: 't1',
        url: 'https://github.com/a/b/pull/1',
      }),
    ).rejects.toThrow('FORBIDDEN');
    await expect(
      caller().setTopicPullRequestDismissed({
        dismissed: true,
        identifier: 'a/b#1',
        topicId: 't1',
      }),
    ).rejects.toThrow('FORBIDDEN');

    expect(mocks.assertCanUseTopicTargets).toHaveBeenCalledWith(
      { db: {}, userId: 'user-1', workspaceId: 'ws-1' },
      ['t1'],
    );
    expect(mocks.linkTopicPullRequest).not.toHaveBeenCalled();
    expect(mocks.setTopicPullRequestDismissed).not.toHaveBeenCalled();
  });

  it('writes once access is confirmed', async () => {
    mocks.assertCanUseTopicTargets.mockResolvedValue([]);

    expect(
      await caller().linkTopicPullRequest({
        source: 'manual',
        topicId: 't1',
        url: 'https://github.com/a/b/pull/1',
      }),
    ).toEqual({ identifier: 'a/b#1', linked: true });
    expect(
      await caller().setTopicPullRequestDismissed({
        dismissed: true,
        identifier: 'a/b#1',
        topicId: 't1',
      }),
    ).toEqual({ updated: true });
  });

  it('looks up the PR identity and omits conversations the caller cannot view', async () => {
    mocks.listTopicsByPullRequest.mockResolvedValue([
      { agentId: 'agent-1', groupId: null, sessionId: null, title: 'Visible', topicId: 'visible' },
      { agentId: 'agent-2', groupId: null, sessionId: null, title: 'Hidden', topicId: 'hidden' },
    ]);
    mocks.createConversationViewFilter.mockResolvedValue(
      (ref: { agentId?: string }) => ref.agentId !== 'agent-2',
    );

    expect(
      await caller().lookupPullRequest({ url: 'https://github.com/a/b/pull/1/files#diff' }),
    ).toEqual({
      data: [{ agentId: 'agent-1', groupId: null, title: 'Visible', topicId: 'visible' }],
      success: true,
    });
    expect(mocks.listTopicsByPullRequest).toHaveBeenCalledWith('a/b#1');
  });

  it('decides the whole list in one filter, each ref carrying its own topic row', async () => {
    const topic = (topicId: string, visibility: 'private' | 'public' | null) => ({
      agentId: 'agent-private',
      groupId: null,
      sessionId: null,
      title: topicId,
      topicId,
      userId: 'other',
      visibility,
      workspaceId: 'ws-1',
    });
    mocks.listTopicsByPullRequest.mockResolvedValue([
      topic('published', 'public'),
      topic('someone-private', 'private'),
    ]);
    mocks.createConversationViewFilter.mockResolvedValue(
      (ref: { topic?: { visibility?: string } }) => ref.topic?.visibility === 'public',
    );

    const result = await caller().lookupPullRequest({ url: 'https://github.com/a/b/pull/1' });

    expect(result.data.map(({ topicId }) => topicId)).toEqual(['published']);
    expect(mocks.createConversationViewFilter).toHaveBeenCalledTimes(1);
    // The topic's own visibility rides on the ref, so the filter decides it
    // from the loaded row instead of only the shared agent's verdict.
    expect(mocks.createConversationViewFilter).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        agentId: 'agent-private',
        topic: expect.objectContaining({ id: 'published', visibility: 'public' }),
      }),
      expect.objectContaining({
        topic: expect.objectContaining({ id: 'someone-private', visibility: 'private' }),
      }),
    ]);
  });

  it('rejects links to GitHub issues before looking up associations', async () => {
    await expect(
      caller().lookupPullRequest({ url: 'https://github.com/a/b/issues/1' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.listTopicsByPullRequest).not.toHaveBeenCalled();
  });
});
