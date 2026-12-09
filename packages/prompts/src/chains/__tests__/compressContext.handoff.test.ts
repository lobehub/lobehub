import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { compressContextSystemPrompt } from '../../prompts';
import { chainCompressContext } from '../compressContext';

const messages = [
  { content: 'Rename the CLI flag to --dry', id: 'u1', role: 'user' },
  { content: 'Renamed in src/cli.ts', id: 'a1', role: 'assistant' },
] as UIChatMessage[];

const userContent = (result: ReturnType<typeof chainCompressContext>) =>
  result.messages![1].content as string;

describe('chainCompressContext', () => {
  it('keeps the system prompt static across first compressions, updates and kept tails', () => {
    const variants = [
      chainCompressContext(messages),
      chainCompressContext(messages, 'Earlier summary'),
      chainCompressContext(messages, 'Earlier summary', { hasKeptRecentHistory: true }),
    ];

    for (const result of variants) {
      expect(result.messages![0]).toEqual({ content: compressContextSystemPrompt, role: 'system' });
    }
  });

  it('asks for a fresh snapshot on the first compression', () => {
    const content = userContent(chainCompressContext(messages));

    expect(content).not.toContain('<existing_summary>');
    expect(content).toContain('<chat_history>');
    expect(content).toContain('Write the snapshot of the conversation above.');
    expect(content).not.toContain('word for word right after the snapshot');
  });

  it('asks to update the earlier snapshots, placed before the new history', () => {
    const content = userContent(chainCompressContext(messages, 'First\n\nSecond'));

    expect(content.indexOf('<existing_summary>\nFirst\n\nSecond\n</existing_summary>')).toBe(0);
    expect(content.indexOf('</existing_summary>')).toBeLessThan(content.indexOf('<chat_history>'));
    expect(content).toContain('possibly more than one');
    expect(content).toContain('Move work that has since finished to Done');
    expect(content).toContain('Remove decisions, plans and facts the new history reverses');
    expect(content).not.toContain('Write the snapshot of the conversation above.');
  });

  it('treats a blank earlier summary as a first compression', () => {
    expect(userContent(chainCompressContext(messages, '  '))).not.toContain('<existing_summary>');
  });

  it('mentions the verbatim recent messages only when they exist', () => {
    expect(
      userContent(chainCompressContext(messages, undefined, { hasKeptRecentHistory: true })),
    ).toContain('word for word right after the snapshot');
    expect(
      userContent(chainCompressContext(messages, undefined, { hasKeptRecentHistory: false })),
    ).not.toContain('word for word right after the snapshot');
  });
});

describe('compressContextSystemPrompt', () => {
  it('drops the compression-ratio target and asks for a third-person hand-off snapshot', () => {
    expect(compressContextSystemPrompt).not.toMatch(/compression ratio|20-40%/);
    for (const heading of [
      '### Goal',
      '### User Constraints & Preferences',
      '### Key Facts & Decisions',
      '### Progress',
      '### Errors & Fixes',
      '### Next Step',
    ])
      expect(compressContextSystemPrompt).toContain(heading);
    expect(compressContextSystemPrompt).toContain('neutral third person');
    expect(compressContextSystemPrompt).toContain('record only what they confirm');
  });
});
