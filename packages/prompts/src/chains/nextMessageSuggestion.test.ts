import type { OpenAIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  chainNextMessageSuggestion,
  NEXT_MESSAGE_SUGGESTION_SCHEMA_NAME,
  parseNextMessageSuggestion,
} from './nextMessageSuggestion';

const user = (content: string): OpenAIChatMessage => ({ content, role: 'user' });
const assistant = (content: string): OpenAIChatMessage => ({ content, role: 'assistant' });

describe('chainNextMessageSuggestion', () => {
  it('renders the conversation as one labelled user message with a single-string schema', () => {
    const result = chainNextMessageSuggestion([user('Fix the bug'), assistant('Open a PR?')])!;

    expect(result.messages.map(({ role }) => role)).toEqual(['system', 'user']);
    expect(result.messages[1].content).toContain('User: Fix the bug\n\nAssistant: Open a PR?');
    expect(result.schema.name).toBe(NEXT_MESSAGE_SUGGESTION_SCHEMA_NAME);
    expect(result.schema.schema.required).toEqual(['message']);
  });

  it('skips the call when there is no reply to react to', () => {
    expect(chainNextMessageSuggestion([])).toBeUndefined();
    expect(chainNextMessageSuggestion([user('hi'), assistant('hello'), user('more')])).toBe(
      undefined,
    );
    // A proactive opening message, before the user said anything.
    expect(chainNextMessageSuggestion([assistant('Welcome')])).toBeUndefined();
    // The run ended on tool calls without saying anything.
    expect(chainNextMessageSuggestion([user('run it'), assistant('  ')])).toBeUndefined();
  });

  it('ignores tool output and empty tool-calling steps', () => {
    const { messages } = chainNextMessageSuggestion([
      user('run the tests'),
      assistant(''),
      { content: 'SECRET LOG', role: 'tool' } as OpenAIChatMessage,
      assistant('All pass'),
    ])!;

    expect(messages[1].content).toContain('User: run the tests\n\nAssistant: All pass');
    expect(messages[1].content).not.toContain('SECRET LOG');
  });

  it('keeps the end of a long reply, where the question to the user is', () => {
    const { messages } = chainNextMessageSuggestion([
      user('review it'),
      assistant(`START${'x'.repeat(5000)}Shall I apply it?`),
    ])!;
    const content = messages[1].content as string;

    expect(content).toContain('START');
    expect(content).toContain('Shall I apply it?');
    expect(content.length).toBeLessThan(2000);
  });

  it('keeps only the most recent turns', () => {
    const history = Array.from({ length: 10 }, (_, i) => [user(`q${i}.`), assistant(`a${i}.`)]);
    const { messages } = chainNextMessageSuggestion(history.flat())!;

    expect(messages[1].content).not.toContain('q5.');
    expect(messages[1].content).toContain('q6.');
    expect(messages[1].content).toContain('a9.');
  });
});

describe('parseNextMessageSuggestion', () => {
  it('returns one clean line', () => {
    expect(parseNextMessageSuggestion('  Go with\n option B ')).toBe('Go with option B');
  });

  it('drops empty, oversized and malformed output', () => {
    expect(parseNextMessageSuggestion('  ')).toBeUndefined();
    expect(parseNextMessageSuggestion('x'.repeat(121))).toBeUndefined();
    expect(parseNextMessageSuggestion(undefined)).toBeUndefined();
    expect(parseNextMessageSuggestion({ text: 'x' })).toBeUndefined();
  });
});
