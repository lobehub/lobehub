// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { buildDefaultAnthropicPayload } from './payload';

describe('buildDefaultAnthropicPayload', () => {
  it('keeps every system message, in order', async () => {
    const payload = await buildDefaultAnthropicPayload({
      enabledContextCaching: false,
      messages: [
        { content: 'Be brief.', role: 'system' },
        { content: 'Always answer in French.', role: 'system' },
        { content: 'Say hello.', role: 'user' },
      ],
      model: 'claude-sonnet-4-5-20250929',
      temperature: 0,
    });

    expect(payload.system).toEqual([
      { cache_control: undefined, text: 'Be brief.\n\nAlways answer in French.', type: 'text' },
    ]);
    expect(payload.messages).toEqual([{ content: 'Say hello.', role: 'user' }]);
  });

  it('skips empty system messages between real ones', async () => {
    const payload = await buildDefaultAnthropicPayload({
      enabledContextCaching: false,
      messages: [
        { content: '  ', role: 'system' },
        { content: 'Always answer in French.', role: 'system' },
        { content: 'Say hello.', role: 'user' },
      ],
      model: 'claude-sonnet-4-5-20250929',
      temperature: 0,
    });

    expect(payload.system).toEqual([
      { cache_control: undefined, text: 'Always answer in French.', type: 'text' },
    ]);
  });
});
