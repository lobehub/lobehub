import { describe, expect, it } from 'vitest';

import type { UIChatMessage } from '@/types/index';

import { MessagesEngine } from '../MessagesEngine';
import type { MessagesEngineParams } from '../types';

const sentAt = { time: '2026-11-21T20:00:00+08:00', timezone: 'Asia/Shanghai' };

const createParams = (overrides?: Partial<MessagesEngineParams>): MessagesEngineParams => ({
  messages: [
    {
      content: 'Check this article',
      createdAt: 1_700_000_000_000,
      id: 'msg-1',
      metadata: { sentAt },
      role: 'user',
      updatedAt: 1_700_000_000_000,
    } as UIChatMessage,
  ],
  model: 'gemini-4-neon',
  provider: 'lobehub',
  systemRole: 'You are a helpful assistant.',
  ...overrides,
});

describe('MessagesEngine send time', () => {
  it('tags the user message with its send time and keeps the date out of the system prompt', async () => {
    const result = await new MessagesEngine(createParams()).process();
    const system = result.messages.find((message) => message.role === 'system');
    const user = result.messages.find((message) => message.role === 'user');

    expect(system?.content as string).not.toContain('Current date');
    expect(user?.content as string).toContain('Check this article');
    expect(user?.content as string).toContain(
      '<sent_at time="2026-11-21T20:00:00+08:00" weekday="Saturday" timezone="Asia/Shanghai" />',
    );
  });

  it('keeps the leading system prefix free of the clock when a tool is activated mid-run', async () => {
    const before = await new MessagesEngine(
      createParams({ toolsConfig: { manifests: [], tools: ['lobe-activator'] } }),
    ).process();
    const after = await new MessagesEngine(
      createParams({
        toolsConfig: {
          manifests: [
            {
              api: [{ description: 'Run tool', name: 'run', parameters: {} }],
              identifier: 'lobe-web-browsing',
              meta: { title: 'lobe-web-browsing' },
              systemRole: 'Use this tool carefully.',
              type: 'builtin',
            },
          ],
          tools: ['lobe-activator', 'lobe-web-browsing'],
        },
      }),
    ).process();

    expect(
      (after.messages[0].content as string).startsWith(before.messages[0].content as string),
    ).toBe(true);
  });

  it('respects enableSentAt: false', async () => {
    const result = await new MessagesEngine(createParams({ enableSentAt: false })).process();
    expect(JSON.stringify(result.messages)).not.toContain('<sent_at');
  });
});
