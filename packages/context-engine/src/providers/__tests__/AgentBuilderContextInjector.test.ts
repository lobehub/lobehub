import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import { AgentBuilderContextInjector } from '../AgentBuilderContextInjector';

describe('AgentBuilderContextInjector', () => {
  const createContext = (): PipelineContext => ({
    initialState: { messages: [] },
    isAborted: false,
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
    ],
    metadata: {},
  });

  it('should point at updateConfig, the tool that takes togglePlugin', async () => {
    const injector = new AgentBuilderContextInjector({
      agentContext: { config: { systemRole: 'You are helpful' } },
      enabled: true,
    });

    const result = await injector.process(createContext());

    expect(result.messages[1].content).toContain('Use updateConfig with togglePlugin');
  });

  it('should include the full systemRole when it is under the preview limit', async () => {
    const head = 'A'.repeat(1622);
    const tail = '\n## Tail section\nKeep this content visible.';
    const systemRole = `${head}${tail}`;
    const injector = new AgentBuilderContextInjector({
      agentContext: {
        config: { systemRole },
      },
      enabled: true,
    });

    const result = await injector.process(createContext());
    const injected = result.messages[1].content;

    expect(injected).toContain(`<systemRole length="${systemRole.length}">`);
    expect(injected).toContain(tail);
    expect(injected).not.toContain(`${head}...`);
  });

  it('should inject model params and the changeable chatConfig fields', async () => {
    const injector = new AgentBuilderContextInjector({
      agentContext: {
        config: {
          chatConfig: { enableReasoning: true, historyCount: 8, searchMode: 'auto' },
          params: { temperature: 0.3 },
        },
      },
      enabled: true,
    });

    const result = await injector.process(createContext());
    const injected = result.messages[1].content;

    expect(injected).toContain(
      '<params>\n    <setting name="temperature">0.3</setting>\n  </params>',
    );
    expect(injected).toContain(
      '<chatConfig>\n    <setting name="enableReasoning">true</setting>\n    <setting name="historyCount">8</setting>\n  </chatConfig>',
    );
    // only fields updateAgentConfig can change are surfaced
    expect(injected).not.toContain('searchMode');
  });

  it('should inject the agent name alongside the title', async () => {
    const injector = new AgentBuilderContextInjector({
      agentContext: {
        meta: { name: '小艾', title: '健康助手' },
      },
      enabled: true,
    });

    const result = await injector.process(createContext());
    const injected = result.messages[1].content;

    expect(injected).toContain('<name>小艾</name>');
    expect(injected).toContain('<title>健康助手</title>');
  });

  it('should fall back to the role when the agent has no personal name', async () => {
    const injector = new AgentBuilderContextInjector({
      agentContext: {
        meta: { title: '健康助手' },
      },
      enabled: true,
    });

    const result = await injector.process(createContext());
    const injected = result.messages[1].content;

    expect(injected).toContain('<name>健康助手</name>');
    expect(injected).toContain('<title>健康助手</title>');
  });

  it('should truncate the systemRole only after 10000 characters', async () => {
    const head = 'A'.repeat(10_000);
    const tail = '\n## Hidden tail\nThis should not be injected.';
    const systemRole = `${head}${tail}`;
    const injector = new AgentBuilderContextInjector({
      agentContext: {
        config: { systemRole },
      },
      enabled: true,
    });

    const result = await injector.process(createContext());
    const injected = result.messages[1].content;

    expect(injected).toContain(`<systemRole length="${systemRole.length}">`);
    expect(injected).toContain(`${head}...`);
    expect(injected).not.toContain(tail);
  });
});
