import { describe, expect, it } from 'vitest';

import {
  isInboxAgentSlug,
  isReservedBuiltinSlug,
  selectAddableAgents,
  toPickableAgents,
} from './selectAddableAgents';

describe('selectAddableAgents', () => {
  it('offers the inbox, which now joins groups as a referenced member', () => {
    const agents = [
      { id: 'inbox', isInbox: true },
      { id: 'a1', isInbox: false },
    ];

    expect(selectAddableAgents(agents, []).map((a) => a.id)).toEqual(['inbox', 'a1']);
  });

  it('excludes agents that are already members', () => {
    const agents = [
      { id: 'a1', isInbox: false },
      { id: 'a2', isInbox: false },
    ];

    expect(selectAddableAgents(agents, ['a1']).map((a) => a.id)).toEqual(['a2']);
  });
});

describe('toPickableAgents', () => {
  const item = (id: string, updatedAt: string, extra: Record<string, unknown> = {}) =>
    ({
      id,
      pinned: false,
      title: id,
      type: 'agent',
      updatedAt: new Date(updatedAt),
      ...extra,
    }) as any;

  it('keeps agents only, newest first, and flags only the inbox slug', () => {
    const picked = toPickableAgents([
      item('old', '2026-01-01'),
      item('group', '2026-05-01', { type: 'group' }),
      item('inbox-agent', '2026-04-01', { slug: 'inbox' }),
      item('builder', '2026-03-02', { slug: 'agent-builder' }),
      item('new', '2026-03-01'),
      item('old', '2026-01-01'),
    ]);

    expect(picked.map((a) => [a.id, a.isInbox])).toEqual([
      ['inbox-agent', true],
      ['builder', false],
      ['new', false],
      ['old', false],
    ]);
    // The inbox is a first-class candidate now; a renamed inbox keeps the
    // `inbox` slug so the flag survives the rename.
    expect(selectAddableAgents(picked, []).map((a) => a.id)).toEqual([
      'inbox-agent',
      'builder',
      'new',
      'old',
    ]);
  });

  it('drops a chat-group member avatar list that is not a single image', () => {
    const [picked] = toPickableAgents([item('a', '2026-01-01', { avatar: [{ avatar: 'x' }] })]);

    expect(picked.avatar).toBeNull();
  });
});

describe('slug guards', () => {
  it('matches only the inbox slug', () => {
    expect(isInboxAgentSlug('inbox')).toBe(true);
    expect(isInboxAgentSlug('agent-builder')).toBe(false);
    expect(isInboxAgentSlug(null)).toBe(false);
  });

  it('flags every reserved builtin except the inbox', () => {
    expect(isReservedBuiltinSlug('agent-builder')).toBe(true);
    expect(isReservedBuiltinSlug('task-agent')).toBe(true);
    expect(isReservedBuiltinSlug('inbox')).toBe(false);
    expect(isReservedBuiltinSlug('my-agent')).toBe(false);
    expect(isReservedBuiltinSlug(undefined)).toBe(false);
  });
});
