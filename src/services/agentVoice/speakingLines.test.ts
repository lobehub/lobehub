import { SPEAKING_STYLE_MAX_LENGTH } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiChatService } from '@/services/aiChat';

import {
  canPickLine,
  composeSpeakingStyle,
  SPEAKING_LINES_MAX_PICKED,
  toSpeakingLines,
  writeSpeakingLines,
} from './speakingLines';

vi.mock('@/services/aiChat', () => ({ aiChatService: { generateJSON: vi.fn() } }));

const heading = '听起来像这样：';

describe('toSpeakingLines', () => {
  it('drops blanks, repeats and line breaks, and keeps at most ten', () => {
    const many = Array.from({ length: 12 }, (_, index) => `第 ${index} 句`);

    expect(
      toSpeakingLines({ lines: [' 诶 等等 ', '', '诶 等等', '算了\n你说'], typing: ' 短句 ' }),
    ).toEqual({ lines: ['诶 等等', '算了 你说'], typing: '短句' });
    expect(toSpeakingLines({ lines: many }).lines).toHaveLength(10);
  });

  it('treats an answer without a line as a failure', () => {
    expect(() => toSpeakingLines({ lines: [' '], typing: '短句' })).toThrow();
    expect(() => toSpeakingLines(null)).toThrow();
  });
});

describe('writeSpeakingLines', () => {
  beforeEach(() => vi.mocked(aiChatService.generateJSON).mockReset());

  it('is traced as its own scenario', async () => {
    vi.mocked(aiChatService.generateJSON).mockResolvedValue({
      data: { lines: ['诶 等等'], typing: '短句' },
    } as never);

    await writeSpeakingLines({ agentId: 'agent-1', locale: 'zh-CN' }, new AbortController());

    expect(vi.mocked(aiChatService.generateJSON).mock.calls[0][0].tracing).toMatchObject({
      agentId: 'agent-1',
      scenario: 'agent_speaking_lines',
      schemaName: 'AgentSpeakingLines',
    });
  });
});

describe('composing a style', () => {
  it('puts how it types first and the picked lines under a heading', () => {
    expect(composeSpeakingStyle({ heading, lines: ['诶 等等', '行吧'], typing: '短句' })).toBe(
      '短句\n\n听起来像这样：\n诶 等等\n行吧',
    );
    expect(composeSpeakingStyle({ heading, lines: ['行吧'], typing: '' })).toBe(
      '听起来像这样：\n行吧',
    );
  });

  it('stops at the number of lines and at the length the field accepts', () => {
    const full = Array.from({ length: SPEAKING_LINES_MAX_PICKED }, (_, index) => `${index}`);
    const rest =
      SPEAKING_STYLE_MAX_LENGTH -
      composeSpeakingStyle({ heading, lines: [''], typing: 'a' }).length;

    expect(canPickLine('行吧', { heading, lines: full.slice(1), typing: '短句' })).toBe(true);
    expect(canPickLine('行吧', { heading, lines: full, typing: '短句' })).toBe(false);
    expect(canPickLine('x'.repeat(rest), { heading, lines: [], typing: 'a' })).toBe(true);
    expect(canPickLine('x'.repeat(rest + 1), { heading, lines: [], typing: 'a' })).toBe(false);
  });
});
