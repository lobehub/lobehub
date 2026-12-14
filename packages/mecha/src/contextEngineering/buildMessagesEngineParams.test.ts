import { PageAgentIdentifier } from '@lobechat/builtin-tool-page-agent';
import { describe, expect, it } from 'vitest';

import { buildMessagesEngineParams } from './buildMessagesEngineParams';
import type { ContextSnapshot } from './types';

const baseSnapshot = (): ContextSnapshot => ({
  agent: { systemRole: 'You are helpful.' },
  model: { model: 'gpt-4', provider: 'openai' },
  run: { messages: [] },
});

describe('buildMessagesEngineParams', () => {
  it('prepares activation proposals alongside durable context replay', () => {
    const snapshot = baseSnapshot();
    snapshot.run.contextReplay = { invocationId: 'assistant' };
    expect(buildMessagesEngineParams(snapshot).toolsConfig?.anchorActivatedTools).toBe(true);
    snapshot.model.provider = 'anthropic';
    expect(buildMessagesEngineParams(snapshot).toolsConfig?.anchorActivatedTools).toBe(true);
  });
  it('prepares activation proposals for Responses providers even with a logical model alias', () => {
    const forProvider = (provider: string) =>
      buildMessagesEngineParams({ ...baseSnapshot(), model: { model: 'my-model', provider } })
        .toolsConfig?.anchorActivatedTools;
    expect(forProvider('openai')).toBe(true);
    expect(forProvider('chatgpt')).toBe(true);
    expect(forProvider('lobehub')).toBe(true);
    expect(forProvider('deepseek')).toBe(true);
    expect(forProvider('my-openai-relay')).toBe(true);
    expect(forProvider('anthropic')).toBe(false);
  });

  it('hides the page agent system role unless the run enabled the tool', () => {
    expect(buildMessagesEngineParams(baseSnapshot()).toolsConfig?.disabledToolIdentifiers).toEqual([
      PageAgentIdentifier,
    ]);

    const withPageAgent = buildMessagesEngineParams({
      ...baseSnapshot(),
      tools: { enabledToolIds: [PageAgentIdentifier] },
    });
    expect(withPageAgent.toolsConfig?.disabledToolIdentifiers).toBeUndefined();

    const explicit = buildMessagesEngineParams({
      ...baseSnapshot(),
      tools: { disabledToolIdentifiers: ['x'], enabledToolIds: [] },
    });
    expect(explicit.toolsConfig?.disabledToolIdentifiers).toEqual(['x']);
  });

  it('only sets skills, topic and document references when there is something to inject', () => {
    const empty = buildMessagesEngineParams({
      ...baseSnapshot(),
      step: { documentReferences: [], topicReferences: [] },
      tools: { enabledSkills: [] },
    });
    expect(empty).not.toHaveProperty('skillsConfig');
    expect(empty).not.toHaveProperty('topicReferences');
    expect(empty).not.toHaveProperty('documentReferences');

    const filled = buildMessagesEngineParams({
      ...baseSnapshot(),
      step: {
        documentReferences: [{ documentId: 'd1' }],
        topicReferences: [{ id: 't1' } as any],
      },
      tools: { enabledSkills: [{ identifier: 's1' } as any] },
    });
    expect(filled.skillsConfig).toEqual({ enabledSkills: [{ identifier: 's1' }] });
    expect(filled.topicReferences).toEqual([{ id: 't1' }]);
    expect(filled.documentReferences).toEqual([{ documentId: 'd1' }]);
  });

  it('leaves out every runtime-prompt input when the world says runtimePrompt none', () => {
    const snapshot: ContextSnapshot = {
      ...baseSnapshot(),
      agent: { identity: { title: 'Weather' }, systemRole: 'You are helpful.' },
      run: { contextReplay: { invocationId: 'assistant' }, enableExpertise: true, messages: [] },
      step: {
        agentManagementContext: {} as any,
        planTodo: { enabled: true },
        workspaceContext: {} as any,
      },
      tools: {
        enabledSkills: [{ identifier: 's1' } as any],
        manifests: [{ identifier: 'lobe-web-browsing' } as any],
        skillChanges: {} as any,
        toolDiscoveryConfig: { availableTools: [] },
      },
      world: { userMemory: { enabled: true } as any },
    };
    const full = buildMessagesEngineParams(snapshot);
    expect(full.contextReplay?.runtimeContext).toBeDefined();

    const params = buildMessagesEngineParams({
      ...snapshot,
      world: { ...snapshot.world, runtimePrompt: 'none' },
    });

    expect(params).toMatchObject({
      enableExpertise: false,
      enableModelInfo: false,
      enableSentAt: false,
      planTodo: { enabled: true },
      systemRole: 'You are helpful.',
      toolsConfig: { manifests: [] },
    });
    expect(params.agentIdentity).toBeUndefined();
    expect(params.contextReplay?.runtimeContext).toBeUndefined();
    expect(params.toolDiscoveryConfig).toBeUndefined();
    for (const key of [
      'agentManagementContext',
      'skillChanges',
      'skillsConfig',
      'userMemory',
      'workspaceContext',
    ]) {
      expect(params).not.toHaveProperty(key);
    }
  });

  it('places world and step facts without leaking undefined keys', () => {
    const params = buildMessagesEngineParams({
      ...baseSnapshot(),
      step: { planTodo: { enabled: true } },
      world: { connectorOwnershipNote: 'note', userTimezone: 'Asia/Shanghai' },
    });

    expect(params.connectorOwnershipNote).toBe('note');
    expect(params.variableGenerators!.timezone()).toBe('Asia/Shanghai');
    expect(params).not.toHaveProperty('timezone');
    expect(params.planTodo).toEqual({ enabled: true });
    expect(params).not.toHaveProperty('agentGroup');
    expect(params).not.toHaveProperty('workspaceContext');
  });

  it('defaults file URLs to the server-safe form and lets the host override', () => {
    expect(buildMessagesEngineParams(baseSnapshot()).fileContext).toEqual({
      enabled: true,
      includeFileUrl: true,
    });
    expect(
      buildMessagesEngineParams({
        ...baseSnapshot(),
        fileContext: { enabled: true, includeFileUrl: false },
      }).fileContext,
    ).toEqual({ enabled: true, includeFileUrl: false });
  });

  it('maps the agent stale-tool-result trim flag through to the engine params', () => {
    expect(buildMessagesEngineParams(baseSnapshot()).enableStaleToolResultTrim).toBeUndefined();

    const disabled = buildMessagesEngineParams({
      ...baseSnapshot(),
      agent: { ...baseSnapshot().agent, enableStaleToolResultTrim: false },
    });
    expect(disabled.enableStaleToolResultTrim).toBe(false);
  });

  it('renders placeholders from the run timezone and lets host variables win', () => {
    const generators = buildMessagesEngineParams({
      ...baseSnapshot(),
      variables: {
        locale: 'zh-CN',
        topic_title: () => 'lazy',
        username: 'arvin',
        workingDirectory: '/repo',
      },
      world: { userTimezone: 'Asia/Tokyo' },
    }).variableGenerators!;

    expect(generators.timezone()).toBe('Asia/Tokyo');
    expect(generators.model()).toBe('gpt-4');
    expect(generators.locale()).toBe('zh-CN');
    expect(generators.username()).toBe('arvin');
    expect(generators.workingDirectory()).toBe('/repo');
    expect(generators.topic_title()).toBe('lazy');
    // Unresolved device placeholders never leak their literal token.
    expect(generators.hostname()).toBe('unknown');
    expect(generators.defaultShell()).not.toContain('{{');
  });

  it('renders every date the model sees from the eval session clock', () => {
    const params = buildMessagesEngineParams({
      ...baseSnapshot(),
      tools: {
        manifests: [
          {
            identifier: 'lobe-web-browsing',
            systemRole: 'Search.\nCurrent date: 2026-10-22',
          } as any,
          { identifier: 'other', systemRole: 'No date here' } as any,
        ],
      },
      world: {
        evalContext: { sessionDate: '2026-07-21', timezone: 'Asia/Shanghai' },
        userTimezone: 'America/New_York',
      },
    });

    expect(params.variableGenerators!.date()).toContain('July 21, 2026');
    expect(params.variableGenerators!.timezone()).toBe('Asia/Shanghai');
    expect(params.toolsConfig?.manifests?.[0].systemRole).toBe('Search.\nCurrent date: 2026-07-21');
    expect(params.toolsConfig?.manifests?.[1].systemRole).toBe('No date here');
  });

  it('renders the eval clock in UTC when the case names no timezone', () => {
    const params = buildMessagesEngineParams({
      ...baseSnapshot(),
      world: { evalContext: { sessionDate: '2026-07-21T23:30:00Z' }, userTimezone: 'Asia/Tokyo' },
    });

    expect(params.variableGenerators!.timezone()).toBe('UTC');
    expect(params.variableGenerators!.date()).toContain('July 21, 2026');
  });
});
