import { describe, expect, it } from 'vitest';

import { resolveTopicFindKey } from './findKeys';

describe('resolveTopicFindKey', () => {
  it('steps with Enter, Shift+Enter, and arrow keys', () => {
    expect(resolveTopicFindKey('Enter', false)).toBe('next');
    expect(resolveTopicFindKey('Enter', true)).toBe('prev');
    expect(resolveTopicFindKey('ArrowDown', false)).toBe('next');
    expect(resolveTopicFindKey('ArrowUp', false)).toBe('prev');
  });

  it('closes with Escape and leaves typing alone', () => {
    expect(resolveTopicFindKey('Escape', false)).toBe('close');
    expect(resolveTopicFindKey('a', false)).toBeUndefined();
    expect(resolveTopicFindKey('Backspace', true)).toBeUndefined();
  });
});
