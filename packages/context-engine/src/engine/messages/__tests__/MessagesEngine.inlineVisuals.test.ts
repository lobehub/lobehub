import { describe, expect, it } from 'vitest';

import type { UIChatMessage } from '@/types/index';

import { MessagesEngine } from '../MessagesEngine';
import type { MessagesEngineParams } from '../types';

const a2uiTool = { description: 'Draw a card', identifier: 'lobe-a2ui', name: 'Cards' };

const createParams = (overrides?: Partial<MessagesEngineParams>): MessagesEngineParams => ({
  messages: [
    {
      content: 'What is the difference between market cap and valuation?',
      createdAt: 1_700_000_000_000,
      id: 'msg-1',
      role: 'user',
      updatedAt: 1_700_000_000_000,
    } as UIChatMessage,
  ],
  capabilities: { isCanUseInlineVisuals: () => true },
  model: 'gemini-4-neon',
  provider: 'lobehub',
  systemRole: 'You are a helpful assistant.',
  ...overrides,
});

const systemOf = async (params: MessagesEngineParams) => {
  const result = await new MessagesEngine(params).process();
  return result.messages[0].content as string;
};

describe('MessagesEngine inline visuals', () => {
  it('teaches the a2ui fence when the card tool is discoverable', async () => {
    const system = await systemOf(
      createParams({ toolDiscoveryConfig: { availableTools: [a2uiTool] } }),
    );

    expect(system).toContain('<inline_visuals>');
    expect(system).toContain('```a2ui');
  });

  it('keeps the guide once the card tool is activated, so the system prefix stays stable', async () => {
    const before = await systemOf(
      createParams({ toolDiscoveryConfig: { availableTools: [a2uiTool] } }),
    );
    const after = await systemOf(
      createParams({
        toolsConfig: {
          manifests: [
            {
              api: [{ description: 'Draw a card', name: 'renderUI', parameters: {} }],
              identifier: 'lobe-a2ui',
              meta: { title: 'Cards' },
              type: 'builtin',
            },
          ],
          tools: ['lobe-a2ui'],
        },
      }),
    );

    const guideOf = (system: string) =>
      system.slice(system.indexOf('<inline_visuals>'), system.indexOf('</inline_visuals>'));
    expect(guideOf(after)).toBe(guideOf(before));
    expect(guideOf(after)).not.toBe('');
  });

  it('leaves the guide out when the agent cannot draw cards', async () => {
    const system = await systemOf(createParams());

    expect(system).not.toContain('<inline_visuals>');
  });

  it('leaves the guide out for a model not cleared for inline visuals', async () => {
    const discoverable = { toolDiscoveryConfig: { availableTools: [a2uiTool] } };

    expect(
      await systemOf(
        createParams({ ...discoverable, capabilities: { isCanUseInlineVisuals: () => false } }),
      ),
    ).not.toContain('<inline_visuals>');
    expect(await systemOf(createParams({ ...discoverable, capabilities: {} }))).not.toContain(
      '<inline_visuals>',
    );
  });

  it('leaves the guide out when the reply is shown somewhere that does not draw fences', async () => {
    const system = await systemOf(
      createParams({ inlineVisuals: false, toolDiscoveryConfig: { availableTools: [a2uiTool] } }),
    );

    expect(system).not.toContain('<inline_visuals>');
  });

  it('leaves the guide out on bot platforms, which would show the raw fence', async () => {
    const system = await systemOf(
      createParams({
        botPlatformContext: { platformName: 'Discord', supportsMarkdown: true },
        toolDiscoveryConfig: { availableTools: [a2uiTool] },
      }),
    );

    expect(system).not.toContain('<inline_visuals>');
  });
});
