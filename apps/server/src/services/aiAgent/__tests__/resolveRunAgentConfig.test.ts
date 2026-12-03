import { buildHeteroExecArgs, getHeterogeneousTaskModelProvider } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentConfigWithId } from '@/server/services/agent';
import { resolveMissingTaskModelConfig } from '@/server/services/task/modelSnapshot';

import { resolveRunAgentConfig } from '../pipeline/resolveRunAgentConfig';

const {
  findRemovedDeviceIds,
  getInfoForAIGeneration,
  getPreference,
  isResourceAuthorOrAdmin,
  resolveConversationMode,
} = vi.hoisted(() => ({
  findRemovedDeviceIds: vi.fn(),
  getInfoForAIGeneration: vi.fn(),
  getPreference: vi.fn(),
  isResourceAuthorOrAdmin: vi.fn(),
  resolveConversationMode: vi.fn(),
}));

vi.mock('../pipeline/removedDeviceBinding', () => ({ findRemovedDeviceIds }));

vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    resolveConversationMode = resolveConversationMode;
  },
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

const deps = {
  db: {} as never,
  userId: 'member-1',
  workspaceId: 'ws-1',
};

const builtinRow = () =>
  ({
    agencyConfig: undefined,
    chatConfig: {},
    id: 'agent-task-recommender',
    model: 'gpt-4',
    plugins: [],
    provider: 'openai',
    slug: 'onboarding-task-recommender',
    systemRole: '',
    userId: 'author-1',
    visibility: 'public',
    workspaceId: 'ws-1',
  }) as never;

describe('resolveRunAgentConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findRemovedDeviceIds.mockResolvedValue(new Set());
    getPreference.mockResolvedValue({});
    isResourceAuthorOrAdmin.mockResolvedValue(false);
    getInfoForAIGeneration.mockResolvedValue({ preferredReplyLanguage: 'en-US' });
    resolveConversationMode.mockImplementation(async (_topicId, fallback) => fallback);
  });

  it('uses a committed topic mode before filtering plugins despite a stale IM override', async () => {
    resolveConversationMode.mockResolvedValue('chat');
    const { agentConfig } = await resolveRunAgentConfig(
      {
        ...deps,
        resolveAgentConfigOrThrow: async () =>
          ({
            ...(builtinRow() as object),
            id: 'agent-regular',
            slug: null,
            chatConfig: { enableAgentMode: true },
          }) as never,
      },
      {
        appContext: { topicId: 'topic-locked' },
        identifier: 'agent-regular',
        toolModeOverride: 'agent',
        throwIfExecutionAborted: async () => {},
      },
    );
    expect(agentConfig.chatConfig?.enableAgentMode).toBe(false);
    expect(agentConfig.chatConfig?.toolMode).toBe('chat');
  });

  it('keeps a builtin runtime execution target over a saved member device override', async () => {
    // A workspace member pinned this agent to their local device …
    getPreference.mockResolvedValue({
      agentDeviceOverrides: {
        'agent-task-recommender': { boundDeviceId: 'dev-1', executionTarget: 'local' },
      },
    });

    const { agentConfig } = await resolveRunAgentConfig(
      { ...deps, resolveAgentConfigOrThrow: async () => builtinRow() },
      { identifier: 'agent-task-recommender', throwIfExecutionAborted: async () => {} },
    );

    // … but the task recommender runtime disables execution outright, and the
    // runtime policy is merged on top of the member preference, not under it.
    expect(agentConfig.agencyConfig?.executionTarget).toBe('none');
  });

  describe('a bound device that was removed', () => {
    const personalRow = (agencyConfig: unknown) =>
      ({
        ...(builtinRow() as object),
        agencyConfig,
        id: 'agent-regular',
        slug: null,
        userId: 'member-1',
        visibility: 'private',
        workspaceId: null,
      }) as never;
    const personalDeps = { db: {} as never, userId: 'member-1' };
    const bound = { boundDeviceId: 'gone', executionTarget: 'device' };

    it('runs as if no device had been chosen', async () => {
      findRemovedDeviceIds.mockResolvedValue(new Set(['gone']));

      const { agentConfig } = await resolveRunAgentConfig(
        { ...personalDeps, resolveAgentConfigOrThrow: async () => personalRow(bound) },
        { identifier: 'agent-regular', throwIfExecutionAborted: async () => {} },
      );

      expect(findRemovedDeviceIds).toHaveBeenCalledWith(expect.anything(), undefined, [
        undefined,
        'gone',
      ]);
      expect(agentConfig.agencyConfig?.boundDeviceId).toBeUndefined();
      expect(agentConfig.agencyConfig?.executionTarget).toBeUndefined();
    });

    it('keeps the binding while the device exists', async () => {
      const { agentConfig } = await resolveRunAgentConfig(
        { ...personalDeps, resolveAgentConfigOrThrow: async () => personalRow(bound) },
        { identifier: 'agent-regular', throwIfExecutionAborted: async () => {} },
      );

      expect(agentConfig.agencyConfig).toMatchObject(bound);
    });

    it('keeps `local` for a desktop request and unsets it for any other origin', async () => {
      findRemovedDeviceIds.mockResolvedValue(new Set(['gone']));
      const local = { boundDeviceId: 'gone', executionTarget: 'local' };
      const run = (localDeviceId?: string) =>
        resolveRunAgentConfig(
          { ...personalDeps, resolveAgentConfigOrThrow: async () => personalRow(local) },
          { identifier: 'agent-regular', localDeviceId, throwIfExecutionAborted: async () => {} },
        );

      const desktop = (await run('this-desktop')).agentConfig.agencyConfig;
      expect(desktop?.executionTarget).toBe('local');
      expect(desktop?.boundDeviceId).toBeUndefined();

      const web = (await run()).agentConfig.agencyConfig;
      expect(web?.executionTarget).toBeUndefined();
      expect(web?.boundDeviceId).toBeUndefined();
    });

    it("returns a member to the shared target when the member's own pick is gone", async () => {
      findRemovedDeviceIds.mockResolvedValue(new Set(['gone']));
      getPreference.mockResolvedValue({ agentDeviceOverrides: { 'agent-regular': bound } });
      const shared = { boundDeviceId: 'build-box', executionTarget: 'device' };

      const { agentConfig, memberDeviceOverride } = await resolveRunAgentConfig(
        {
          ...deps,
          resolveAgentConfigOrThrow: async () =>
            ({
              ...(builtinRow() as object),
              agencyConfig: shared,
              id: 'agent-regular',
              slug: null,
            }) as never,
        },
        { identifier: 'agent-regular', throwIfExecutionAborted: async () => {} },
      );

      expect(agentConfig.agencyConfig).toMatchObject(shared);
      // no longer an explicit pick, so the shared target stays workspace-scoped
      expect(memberDeviceOverride?.executionTarget).toBeUndefined();
    });
  });

  it('reads the reply language for the share visitor, not the owner, on a shared-agent run', async () => {
    getInfoForAIGeneration.mockImplementation(async (_db: unknown, userId: string) => ({
      preferredReplyLanguage: userId === 'visitor-1' ? 'ja-JP' : 'en-US',
    }));

    const { agentConfig } = await resolveRunAgentConfig(
      {
        ...deps,
        resolveAgentConfigOrThrow: async () =>
          ({ ...(builtinRow() as object), id: 'agent-regular', slug: null }) as never,
      },
      {
        identifier: 'agent-regular',
        shareVisitorUserId: 'visitor-1',
        throwIfExecutionAborted: async () => {},
      },
    );

    expect(getInfoForAIGeneration).toHaveBeenCalledWith(expect.anything(), 'visitor-1');
    expect(agentConfig.systemRole).toContain('Preferred reply language: ja-JP');
  });

  it('reads the reply language for the caller on an ordinary run', async () => {
    await resolveRunAgentConfig(
      {
        ...deps,
        resolveAgentConfigOrThrow: async () =>
          ({ ...(builtinRow() as object), id: 'agent-regular', slug: null }) as never,
      },
      { identifier: 'agent-regular', throwIfExecutionAborted: async () => {} },
    );

    expect(getInfoForAIGeneration).toHaveBeenCalledWith(expect.anything(), 'member-1');
  });

  it('applies a saved member device override to a regular workspace agent', async () => {
    getPreference.mockResolvedValue({
      agentDeviceOverrides: {
        'agent-regular': { boundDeviceId: 'dev-1', executionTarget: 'local' },
      },
    });

    const { agentConfig, memberDeviceOverride } = await resolveRunAgentConfig(
      {
        ...deps,
        resolveAgentConfigOrThrow: async () =>
          ({ ...(builtinRow() as object), id: 'agent-regular', slug: null }) as never,
      },
      { identifier: 'agent-regular', throwIfExecutionAborted: async () => {} },
    );

    expect(memberDeviceOverride).toEqual({ boundDeviceId: 'dev-1', executionTarget: 'local' });
    expect(agentConfig.agencyConfig?.executionTarget).toBe('local');
  });

  // A Channel run with no device picked follows the requester's own device for the Agent, as
  // their ordinary conversation would; the frozen snapshot still decides the model.
  describe('a dispatcher snapshot', () => {
    const regular = () =>
      ({ ...(builtinRow() as object), id: 'agent-regular', slug: null }) as never;
    const run = (snapshotFollowsCallerDevice?: boolean) =>
      resolveRunAgentConfig(
        { ...deps, resolveAgentConfigOrThrow: async () => regular() },
        {
          agentConfigSnapshot: { model: 'gpt-5', provider: 'openai' } as never,
          identifier: 'agent-regular',
          snapshotFollowsCallerDevice,
          throwIfExecutionAborted: async () => {},
        },
      );

    beforeEach(() => {
      getPreference.mockResolvedValue({
        agentDeviceOverrides: {
          'agent-regular': { boundDeviceId: 'dev-1', executionTarget: 'local' },
        },
        agentModelOverrides: { 'agent-regular': { model: 'claude', provider: 'anthropic' } },
      });
    });

    it("layers the caller's device override when it follows the caller's device", async () => {
      const { agentConfig, memberDeviceOverride } = await run(true);

      expect(memberDeviceOverride).toEqual({ boundDeviceId: 'dev-1', executionTarget: 'local' });
      expect(agentConfig.agencyConfig?.executionTarget).toBe('local');
      expect(agentConfig.model).toBe('gpt-5');
    });

    it('applies no member override otherwise', async () => {
      const { agentConfig, memberDeviceOverride } = await run();

      expect(memberDeviceOverride).toBeUndefined();
      expect(agentConfig.agencyConfig?.executionTarget).not.toBe('local');
      expect(getPreference).not.toHaveBeenCalled();
    });
  });
});

describe('Codex Task model overrides', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findRemovedDeviceIds.mockResolvedValue(new Set());
    getPreference.mockResolvedValue({});
    isResourceAuthorOrAdmin.mockResolvedValue(false);
    getInfoForAIGeneration.mockResolvedValue({ preferredReplyLanguage: 'en-US' });
  });

  it.each(['codex', undefined])(
    'applies a Task model with provider %s before snapshots are built',
    async (providerOverride) => {
      const row: AgentConfigWithId = {
        ...(builtinRow() as AgentConfigWithId),
        agencyConfig: {
          heterogeneousProvider: {
            args: ['--model', 'gpt-5.5'],
            effort: 'high',
            speed: 'fast',
            type: 'codex',
          },
        },
        id: 'agent-codex',
        slug: null,
      };
      const { agentConfig } = await resolveRunAgentConfig(
        { ...deps, resolveAgentConfigOrThrow: async () => row },
        {
          identifier: row.id,
          modelOverride: 'gpt-5.4',
          providerOverride,
          throwIfExecutionAborted: async () => {},
        },
      );

      expect(buildHeteroExecArgs(agentConfig.agencyConfig!.heterogeneousProvider!)).toEqual([
        '--model',
        'gpt-5.4',
        '--effort',
        'high',
        '--speed',
        'fast',
      ]);
    },
  );

  it("keeps an API binding when the Task sends the runtime's own snapshot", async () => {
    const apiConfig = { model: 'deepseek-v4-pro', providerId: 'deepseek' };
    const row: AgentConfigWithId = {
      ...(builtinRow() as AgentConfigWithId),
      agencyConfig: { heterogeneousProvider: { apiConfig, authMode: 'api', type: 'codex' } },
      id: 'agent-codex-api',
      slug: null,
    };
    const { agentConfig } = await resolveRunAgentConfig(
      { ...deps, resolveAgentConfigOrThrow: async () => row },
      {
        identifier: row.id,
        modelOverride: 'codex',
        providerOverride: 'openai',
        throwIfExecutionAborted: async () => {},
      },
    );

    expect(agentConfig.agencyConfig?.heterogeneousProvider?.apiConfig).toEqual(apiConfig);
  });
  // An Agent row's chat-model snapshot is not an API binding: it must neither
  // replace the configured binding nor manufacture one when none exists.
  it.each([[{ model: 'deepseek-v4-pro', providerId: 'deepseek' }], [undefined]])(
    'ignores a Task chat-model snapshot on an API binding (%o)',
    async (apiConfig) => {
      const row: AgentConfigWithId = {
        ...(builtinRow() as AgentConfigWithId),
        agencyConfig: { heterogeneousProvider: { apiConfig, authMode: 'api', type: 'codex' } },
        id: 'agent-codex-api',
        slug: null,
      };
      const { agentConfig } = await resolveRunAgentConfig(
        { ...deps, resolveAgentConfigOrThrow: async () => row },
        {
          identifier: row.id,
          modelOverride: 'gpt-4o-mini',
          providerOverride: 'openai',
          throwIfExecutionAborted: async () => {},
        },
      );

      expect(agentConfig.agencyConfig?.heterogeneousProvider?.apiConfig).toEqual(apiConfig);
    },
  );

  // ROOT CAUSE:
  // Model-only backfill previously paired a native/API model with the row's
  // wrapper provider, which the execution resolver treated as a new API binding.
  /** @example Backfilled personal API Tasks retain the binding during execution resolution. */
  it('applies model-only backfill without replacing the personal API provider', async () => {
    const row: AgentConfigWithId = {
      ...(builtinRow() as AgentConfigWithId),
      agencyConfig: {
        heterogeneousProvider: {
          authMode: 'api',
          type: 'codex',
          apiConfig: { model: 'gpt-5.4', providerId: 'personal-provider' },
        },
      },
      id: 'agent-codex-api',
      slug: null,
    };
    const missing = resolveMissingTaskModelConfig(
      { model: 'gpt-5.4-mini' },
      { model: 'codex', provider: 'openai' },
      getHeterogeneousTaskModelProvider(row.agencyConfig?.heterogeneousProvider),
    );
    const { agentConfig } = await resolveRunAgentConfig(
      { ...deps, resolveAgentConfigOrThrow: async () => row },
      {
        identifier: row.id,
        modelOverride: 'gpt-5.4-mini',
        providerOverride: missing.provider,
        throwIfExecutionAborted: async () => {},
      },
    );
    /** @example The requested model and original provider reach the same binding. */
    expect(agentConfig.agencyConfig?.heterogeneousProvider?.apiConfig).toEqual({
      model: 'gpt-5.4-mini',
      providerId: 'personal-provider',
    });
  });

  /** @example Incomplete API configuration cannot be manufactured from the wrapper snapshot. */
  it('keeps missing API configuration missing after model-only backfill', async () => {
    const row: AgentConfigWithId = {
      ...(builtinRow() as AgentConfigWithId),
      agencyConfig: { heterogeneousProvider: { authMode: 'api', type: 'codex' } },
      id: 'agent-codex-api',
      slug: null,
    };
    const missing = resolveMissingTaskModelConfig(
      { model: 'gpt-5.4-mini' },
      { model: 'codex', provider: 'openai' },
      getHeterogeneousTaskModelProvider(row.agencyConfig?.heterogeneousProvider),
    );
    const { agentConfig } = await resolveRunAgentConfig(
      { ...deps, resolveAgentConfigOrThrow: async () => row },
      {
        identifier: row.id,
        modelOverride: 'gpt-5.4-mini',
        providerOverride: missing.provider,
        throwIfExecutionAborted: async () => {},
      },
    );
    /** @example The dispatch guard still sees an unconfigured binding. */
    expect(agentConfig.agencyConfig?.heterogeneousProvider?.apiConfig).toBeUndefined();
  });
});
