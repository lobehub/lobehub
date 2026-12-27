import { describe, expect, it } from 'vitest';

import { resolveUpdatedIdentity } from './updatedIdentity';

const stored = { avatar: '🤖', name: '小宁', title: 'AI 专家' };

describe('resolveUpdatedIdentity', () => {
  it('names the agent by its new name, with the new role beside it', () => {
    expect(
      resolveUpdatedIdentity({ avatar: '🦊', name: '苏芒', title: 'AI Researcher' }, stored),
    ).toEqual({ avatar: '🦊', label: '苏芒', role: 'AI Researcher' });
  });

  it('has something to show when only the name changed', () => {
    expect(resolveUpdatedIdentity({ name: '苏芒' }, stored)).toEqual({
      avatar: '🤖',
      label: '苏芒',
      role: undefined,
    });
  });

  it('keeps the name when only the role or the avatar changed', () => {
    expect(resolveUpdatedIdentity({ title: 'AI Researcher' }, stored)).toMatchObject({
      label: '小宁',
      role: 'AI Researcher',
    });
    expect(resolveUpdatedIdentity({ avatar: '🦊' }, stored)).toMatchObject({
      avatar: '🦊',
      label: '小宁',
      role: undefined,
    });
  });

  it('does not repeat the role of an agent without a name', () => {
    expect(resolveUpdatedIdentity({ title: 'Reviewer' }, {})).toMatchObject({
      label: 'Reviewer',
      role: undefined,
    });
  });

  it('yields nothing when the update left the identity alone', () => {
    expect(resolveUpdatedIdentity({}, stored)).toBeUndefined();
    expect(resolveUpdatedIdentity(undefined, stored)).toBeUndefined();
  });
});
