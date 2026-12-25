import { describe, expect, it } from 'vitest';

import { matchLibrary } from './matchLibrary';

describe('matchLibrary', () => {
  it('keeps every library while nothing is typed', () => {
    expect(matchLibrary('', 'Design')).toBe(true);
    expect(matchLibrary('   ', null, undefined)).toBe(true);
  });

  it('matches the name or the description, whatever the case', () => {
    expect(matchLibrary('DESIGN', 'design notes', null)).toBe(true);
    expect(matchLibrary('写作', '空谷', '风格写作助手')).toBe(true);
    expect(matchLibrary('budget', 'design notes', 'Colors')).toBe(false);
  });

  it('needs every word, in any order and across both fields', () => {
    expect(matchLibrary('review  backend', 'Backend helper', 'Code review')).toBe(true);
    expect(matchLibrary('backend budget', 'Backend helper', 'Code review')).toBe(false);
  });
});
