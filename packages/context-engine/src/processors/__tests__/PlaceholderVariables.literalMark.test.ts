import type * as Nanoid from 'nanoid';
import { afterEach, describe, expect, it, vi } from 'vitest';

const bodies = vi.hoisted(() => ({ queue: [] as string[] }));

vi.mock('nanoid', async (importOriginal) => {
  const actual = await importOriginal<typeof Nanoid>();
  return {
    ...actual,
    customAlphabet: (alphabet: string, size: number) => {
      const generate = actual.customAlphabet(alphabet, size);
      return () => bodies.queue.shift() ?? generate();
    },
  };
});

const { createConversationLiteralMark } = await import('../PlaceholderVariables');

const MARK_SHAPE = /^\uE000[\da-f]{24}\uE001$/;

describe('createConversationLiteralMark', () => {
  afterEach(() => {
    bodies.queue.length = 0;
    vi.unstubAllGlobals();
  });

  it('wraps a 24-char hex body in the private-use delimiters', () => {
    expect(createConversationLiteralMark([])).toMatch(MARK_SHAPE);
  });

  it('returns a different mark on every run', () => {
    const marks = new Set(Array.from({ length: 50 }, () => createConversationLiteralMark([])));

    expect(marks.size).toBe(50);
  });

  it('draws again when the body already occurs in the messages', () => {
    const taken = 'a'.repeat(24);
    const fresh = 'b'.repeat(24);
    bodies.queue.push(taken, fresh);
    const messages = [{ content: `pasted \uE000${taken}\uE001 text`, role: 'user' }];

    expect(createConversationLiteralMark(messages)).toBe(`\uE000${fresh}\uE001`);
  });

  it('does not need crypto.randomUUID (missing outside secure contexts)', () => {
    vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(crypto) });

    expect(createConversationLiteralMark([])).toMatch(MARK_SHAPE);
  });
});
