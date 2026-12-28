import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deployGo } from '@/server/modules/AgentLoop/deployment.testHelper';

import { createGroupAgentTopic, resolvePrecreatedTopicSnapshot } from '../pipeline/precreatedTopic';

const { getInfoForAIGeneration, getPreference, isResourceAuthorOrAdmin } = vi.hoisted(() => ({
  getInfoForAIGeneration: vi.fn(),
  getPreference: vi.fn(),
  isResourceAuthorOrAdmin: vi.fn(),
}));

vi.mock('@/database/models/workspaceUserSettings', () => ({
  WorkspaceUserSettingsModel: class {
    getPreference = getPreference;
  },
}));

vi.mock('@/database/models/user', () => ({
  UserModel: { getInfoForAIGeneration },
}));

vi.mock('@/server/services/resourcePermission', () => ({
  isResourceAuthorOrAdmin,
}));

const agentRow = () =>
  ({
    agencyConfig: undefined,
    chatConfig: {},
    id: 'agent-a',
    model: 'gpt-4o',
    plugins: [],
    provider: 'openai',
    slug: 'agent-a',
    systemRole: '',
    userId: 'user-1',
    visibility: 'private',
  }) as never;

const deps = () => ({
  db: {} as never,
  resolveAgentConfigOrThrow: async () => agentRow(),
  userId: 'user-1',
});

// A topic can be written before `setupTurn` ever runs for it, and `setupTurn`
// only snapshots the topics it creates itself. Without this snapshot a
// pre-created row carries neither `model` nor `provider`, so it silently
// follows every later agent-default change instead of keeping the
// configuration it was created under.
describe('resolvePrecreatedTopicSnapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPreference.mockResolvedValue({});
    isResourceAuthorOrAdmin.mockResolvedValue(false);
    getInfoForAIGeneration.mockResolvedValue({ preferredReplyLanguage: 'en-US' });
  });

  it('pins the agent model and provider for the pre-created topic', async () => {
    const { snapshot } = await resolvePrecreatedTopicSnapshot(deps(), 'agent-a');

    expect(snapshot).toMatchObject({ model: 'gpt-4o', provider: 'openai' });
  });
});

describe('createGroupAgentTopic', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPreference.mockResolvedValue({});
    isResourceAuthorOrAdmin.mockResolvedValue(false);
    getInfoForAIGeneration.mockResolvedValue({ preferredReplyLanguage: 'en-US' });
  });

  it('rejects a Go-default supervisor before creating a group topic or moving messages', async () => {
    deployGo();
    const create = vi.fn().mockResolvedValue({ id: 'must-not-be-created' });
    await expect(
      createGroupAgentTopic(
        {
          ...deps(),
          resolveAgentConfigOrThrow: async () =>
            Object.assign(agentRow(), { chatConfig: { newTopicHarness: 'go-v1' } }),
          topicRepo: { create } as never,
        },
        {
          agentId: 'agent-a',
          groupId: 'group-1',
          message: 'test',
          newTopic: { title: 'New', topicMessageIds: ['msg-1'] },
        },
      ),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(create).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('creates it where the Go engine is not deployed, whatever the default says', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'topic-new' });
    const chatConfig = { newTopicHarness: 'go-v1' };
    await expect(
      createGroupAgentTopic(
        {
          ...deps(),
          resolveAgentConfigOrThrow: async () => Object.assign(agentRow(), { chatConfig }),
          topicRepo: { create } as never,
        },
        { agentId: 'agent-a', groupId: 'group-1', message: 'test' },
      ),
    ).resolves.toBe('topic-new');
  });

  it('creates the group topic of an external agent whatever its default engine is', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'topic-new' });
    await expect(
      createGroupAgentTopic(
        {
          ...deps(),
          resolveAgentConfigOrThrow: async () =>
            Object.assign(agentRow(), {
              agencyConfig: { heterogeneousProvider: { type: 'codex' } },
              chatConfig: { newTopicHarness: 'go-v1' },
            }),
          topicRepo: { create } as never,
        },
        { agentId: 'agent-a', groupId: 'group-1', message: 'test' },
      ),
    ).resolves.toBe('topic-new');
  });

  // Re-parenting `topicMessageIds` is a cross-aggregate write: it must go
  // through the repository, since TopicModel.create refuses a messages list.
  it('creates the topic through the repository with the adopted messages', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'topic-new' });

    const topicId = await createGroupAgentTopic(
      { ...deps(), topicRepo: { create } as never },
      {
        agentId: 'agent-a',
        groupId: 'group-1',
        message: 'hello group',
        newTopic: { title: 'Group topic', topicMessageIds: ['msg-1', 'msg-2'] },
      },
    );

    expect(topicId).toBe('topic-new');
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent-a',
        groupId: 'group-1',
        messages: ['msg-1', 'msg-2'],
        title: 'Group topic',
      }),
    );
  });

  // Regression: a message sent as "[Image #1] [Image #2] dup test" was titled
  // "Image #1 dup test".
  it('leaves inline image references out of the fallback title', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'topic-new' });

    await createGroupAgentTopic(
      { ...deps(), topicRepo: { create } as never },
      { agentId: 'agent-a', groupId: 'group-1', message: '[Image #1] [Image #2] dup test' },
    );

    expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: 'dup test' }));
  });
});
