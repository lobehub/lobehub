import { describe, expect, it } from 'vitest';

import type { AgentConfigSnapshot } from './resolveAgentConfig';
import { resolveAgentConfig } from './resolveAgentConfig';

/**
 * These rules used to read the browser's Zustand stores directly, which is why
 * the server re-implemented them against its own models. The point of the
 * extraction is that they now run anywhere — so this suite builds the snapshot
 * by hand and never mocks a store. If a store read creeps back in, these fail
 * where the client-side suite would still pass.
 */
const snapshot = (overrides: Partial<AgentConfigSnapshot> = {}): AgentConfigSnapshot => ({
  agentConfig: { model: 'gpt-5', provider: 'openai', systemRole: 'You are helpful.' } as never,
  canManage: true,
  chatConfig: {} as never,
  ...overrides,
});

describe('resolveAgentConfig without a host', () => {
  it('normalizes a historical chat topic mode and member override to Agent mode', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1' },
      snapshot({
        agent: { visibility: 'public', workspaceId: 'ws' },
        canManage: false,
        chatConfig: { enableAgentMode: false },
        conversationMode: 'chat',
        memberModeOverride: false,
      }),
    );
    expect(resolved.chatConfig.enableAgentMode).toBe(true);
    expect(resolved.chatConfig.toolMode).toBe('agent');
  });

  it('preserves a focused custom toolset when the parent topic is Agent', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1', isSubAgent: true },
      snapshot({
        chatConfig: { toolMode: 'custom' },
        conversationMode: 'agent',
      }),
    );
    expect(resolved.chatConfig.toolMode).toBe('custom');
  });
  it('resolves a regular agent from a hand-built snapshot', () => {
    const resolved = resolveAgentConfig({ agentId: 'agt_1' }, snapshot());

    expect(resolved.isBuiltinAgent).toBe(false);
    expect(resolved.agentConfig.systemRole).toContain('You are helpful.');
    expect(resolved.chatConfig).toBeDefined();
  });

  it('appends the reply-language instruction from the snapshot', () => {
    const resolved = resolveAgentConfig({ agentId: 'agt_1' }, snapshot({ userLocale: 'zh-CN' }));

    expect(resolved.agentConfig.systemRole).toContain('Preferred reply language: zh-CN.');
    expect(resolved.agentConfig.systemRole).toContain(
      'Use this language unless the user explicitly asks to switch.',
    );
  });

  it('leaves the system role alone when no locale is supplied', () => {
    const resolved = resolveAgentConfig({ agentId: 'agt_1' }, snapshot());

    expect(resolved.agentConfig.systemRole).toBe('You are helpful.');
  });

  it('returns no plugins when the caller disables tools', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1', disableTools: true },
      snapshot({ agentConfig: { plugins: ['lobe-web-browsing'] } as never }),
    );

    expect(resolved.plugins).toEqual([]);
  });

  it('carries the agent config plugins through for a regular agent', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1' },
      snapshot({ agentConfig: { plugins: ['lobe-web-browsing'] } as never }),
    );

    expect(resolved.plugins).toContain('lobe-web-browsing');
  });

  it('treats auto entries as enabled in Custom mode while normalizing legacy enableAgentMode=false to Agent activator mode', () => {
    const plugins = [
      { identifier: 'lobe-image-generation', mode: 'auto' },
      { builtinOverride: true, identifier: 'lobe-task', mode: 'auto' },
      { identifier: 'lobe-video-generation', mode: 'disabled' },
    ];

    expect(
      resolveAgentConfig(
        { agentId: 'agt_1' },
        snapshot({
          agentConfig: { plugins } as never,
          chatConfig: { enableAgentMode: false } as never,
        }),
      ).plugins,
    ).toEqual([]);

    expect(
      resolveAgentConfig(
        { agentId: 'agt_1' },
        snapshot({
          agentConfig: { plugins } as never,
          chatConfig: { toolMode: 'custom' } as never,
        }),
      ).plugins,
    ).toEqual(['lobe-image-generation', 'lobe-task']);

    // Agent mode still defers auto and on-demand builtins to the activator.
    expect(
      resolveAgentConfig(
        { agentId: 'agt_1' },
        snapshot({
          agentConfig: { plugins } as never,
          chatConfig: { enableAgentMode: true } as never,
        }),
      ).plugins,
    ).toEqual([]);
  });

  it('prefers the caller plugins over the stored ones', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1', plugins: ['lobe-local-system'] },
      snapshot({ agentConfig: { plugins: ['lobe-web-browsing'] } as never }),
    );

    expect(resolved.plugins).toEqual(['lobe-local-system']);
  });

  it('ignores a historical workspace member mode override', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1' },
      snapshot({
        agent: { visibility: 'public', workspaceId: 'ws_1' },
        canManage: false,
        memberModeOverride: false,
      }),
    );

    expect(resolved.chatConfig.enableAgentMode).toBeUndefined();
  });

  it('strips legacy Chat-mode sampling overrides from ordinary Agent runs', () => {
    const storedParams = {
      forkedFromIdentifier: 'market-agent',
      frequency_penalty: 0.4,
      max_tokens: 512,
      presence_penalty: 0.3,
      reasoning_effort: 'high',
      temperature: 0.2,
      top_p: 0.8,
    };
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1' },
      snapshot({
        agentConfig: {
          model: 'gpt-5',
          params: storedParams,
          provider: 'openai',
          systemRole: 'You are helpful.',
        } as never,
        chatConfig: { enableMaxTokens: true, enableReasoningEffort: true } as never,
      }),
    );

    expect(resolved.agentConfig.params).toEqual({ forkedFromIdentifier: 'market-agent' });
    expect(storedParams.temperature).toBe(0.2);
    expect(storedParams.max_tokens).toBe(512);
  });

  it('lets a collaborative builtin member keep their own model, even as a manager', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1' },
      snapshot({
        // A collaborative builtin needs all three of these to be recognised.
        agent: { slug: 'inbox', virtual: true, visibility: 'public', workspaceId: 'ws_1' },
        canManage: true,
        memberModelOverride: { model: 'my-own-pick', provider: 'openai' },
      }),
    );

    // These rows have no shared default to manage, so an admin reads their own
    // choice like anyone else. A host that cannot express `slug` and `virtual`
    // in the snapshot would classify this as an ordinary agent and hand the
    // member the workspace-shared model instead — invisible from the browser,
    // which happens to pass a richer object.
    expect(resolved.agentConfig.model).toBe('my-own-pick');
  });

  it('keeps the shared model for an ordinary workspace agent a manager owns', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1' },
      snapshot({
        // Same row minus the collaborative discriminators.
        agent: { visibility: 'public', workspaceId: 'ws_1' },
        canManage: true,
        memberModelOverride: { model: 'my-own-pick', provider: 'openai' },
      }),
    );

    expect(resolved.agentConfig.model).toBe('gpt-5');
  });

  it('treats a legacy row holding a reserved slug as an ordinary agent', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1' },
      snapshot({
        // `virtual` is what provisioning writes; a slug alone is not enough.
        agent: { slug: 'inbox', visibility: 'public', workspaceId: 'ws_1' },
        canManage: true,
        memberModelOverride: { model: 'my-own-pick', provider: 'openai' },
      }),
    );

    expect(resolved.agentConfig.model).toBe('gpt-5');
  });

  it('ignores a member mode override when the caller can manage the agent', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1' },
      snapshot({
        agent: { visibility: 'public', workspaceId: 'ws_1' },
        canManage: true,
        memberModeOverride: false,
      }),
    );

    // A manager reads the shared row, so their own member pick stays dormant.
    expect(resolved.chatConfig.enableAgentMode).toBeUndefined();
  });

  it('lets a per-call model override outrank the member pick and the shared default', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1', modelOverride: { model: 'pinned-model' } },
      snapshot({
        agent: { visibility: 'public', workspaceId: 'ws_1' },
        canManage: false,
        memberModelOverride: { model: 'member-model', provider: 'anthropic' },
      }),
    );

    // Model is pinned by the call; provider still comes from the member pick.
    expect(resolved.agentConfig.model).toBe('pinned-model');
    expect(resolved.agentConfig.provider).toBe('anthropic');
  });

  describe('heterogeneous agents', () => {
    const heteroSnapshot = (overrides: Partial<AgentConfigSnapshot> = {}) =>
      snapshot({
        agent: { visibility: 'public', workspaceId: 'ws_1' },
        agentConfig: {
          agencyConfig: {
            heterogeneousProvider: { effort: 'high', model: 'opus', type: 'claude-code' },
          },
          model: 'claude-code',
          provider: 'claude-code',
        } as never,
        canManage: false,
        ...overrides,
      });

    it('applies a member model pick to the CLI model and keeps the runtime wrapper', () => {
      const resolved = resolveAgentConfig(
        { agentId: 'agt_1' },
        heteroSnapshot({ memberModelOverride: { model: 'sonnet', provider: 'claude-code' } }),
      );

      // The wrapper model routes the run to the CLI; replacing it with `sonnet`
      // would make the run look like an ordinary chat model.
      expect(resolved.agentConfig.model).toBe('claude-code');
      expect(resolved.agentConfig.agencyConfig?.heterogeneousProvider).toMatchObject({
        effort: 'high',
        model: 'sonnet',
        type: 'claude-code',
      });
    });

    it('keeps the shared CLI model for a manager', () => {
      const resolved = resolveAgentConfig(
        { agentId: 'agt_1' },
        heteroSnapshot({
          canManage: true,
          memberModelOverride: { model: 'sonnet', provider: 'claude-code' },
        }),
      );

      expect(resolved.agentConfig.agencyConfig?.heterogeneousProvider?.model).toBe('opus');
    });

    it('keeps the shared CLI model under a fixed policy', () => {
      const resolved = resolveAgentConfig(
        { agentId: 'agt_1' },
        heteroSnapshot({
          agentConfig: {
            agencyConfig: {
              heterogeneousProvider: { model: 'opus', type: 'claude-code' },
              modelSelectionPolicy: 'fixed',
            },
            model: 'claude-code',
            provider: 'claude-code',
          } as never,
          memberModelOverride: { model: 'sonnet', provider: 'claude-code' },
        }),
      );

      expect(resolved.agentConfig.agencyConfig?.heterogeneousProvider?.model).toBe('opus');
    });

    it('ignores a member pick made for another runtime', () => {
      const resolved = resolveAgentConfig(
        { agentId: 'agt_1' },
        heteroSnapshot({ memberModelOverride: { model: 'gpt-5', provider: 'openai' } }),
      );

      expect(resolved.agentConfig.model).toBe('claude-code');
      expect(resolved.agentConfig.agencyConfig?.heterogeneousProvider?.model).toBe('opus');
    });
  });

  it('keeps a user-customized system role on a builtin row over the runtime one', () => {
    const customized = resolveAgentConfig(
      { agentId: 'agt_inbox' },
      snapshot({
        agentConfig: { model: 'gpt-5', provider: 'openai', systemRole: 'Mine.' } as never,
        slug: 'inbox',
      }),
    );
    expect(customized.isBuiltinAgent).toBe(true);
    expect(customized.agentConfig.systemRole).toBe('Mine.');

    const empty = resolveAgentConfig(
      { agentId: 'agt_inbox' },
      snapshot({
        agentConfig: { model: 'gpt-5', provider: 'openai', systemRole: '' } as never,
        slug: 'inbox',
      }),
    );
    // The row has no system role, so the runtime one fills it in.
    expect(empty.agentConfig.systemRole).toBeTruthy();
    expect(empty.agentConfig.systemRole).not.toBe('');
  });
});

describe('resolveAgentConfig page agent injection', () => {
  const pageAgent = 'lobe-page-agent';

  it('injects the page agent in page scope', () => {
    const resolved = resolveAgentConfig({ agentId: 'agt_1', scope: 'page' }, snapshot());

    expect(resolved.plugins).toContain(pageAgent);
  });

  it('leaves the page agent out when it cannot run here', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1', pageAgentUnavailable: true, scope: 'page' },
      snapshot({ agentConfig: { plugins: [pageAgent, 'lobe-web-browsing'] } as never }),
    );

    expect(resolved.plugins).not.toContain(pageAgent);
    expect(resolved.plugins).toContain('lobe-web-browsing');
  });

  it('drops the page agent outside page scope', () => {
    const resolved = resolveAgentConfig(
      { agentId: 'agt_1' },
      snapshot({ agentConfig: { plugins: [pageAgent] } as never }),
    );

    expect(resolved.plugins).not.toContain(pageAgent);
  });
});
