import { describe, expect, it } from 'vitest';

import { clearColumnFilter, getCreatorOptions, getSelectedOption } from './options';

const creators = {
  agents: [{ id: 'agent-1', name: 'Scanner' }],
  users: [{ id: 'user-1', username: 'ada' }],
};

describe('creator filter options', () => {
  it('offers yourself and your agents in the single personal column', () => {
    expect(getCreatorOptions(creators, 'creator', false).map((option) => option.filter)).toEqual([
      { creatorAgentId: null },
      { creatorAgentId: 'agent-1' },
    ]);
  });

  it('offers members and agents in separate workspace columns', () => {
    expect(getCreatorOptions(creators, 'creator', true).map((option) => option.filter)).toEqual([
      { creatorUserId: 'user-1' },
    ]);
    expect(getCreatorOptions(creators, 'agent', true).map((option) => option.filter)).toEqual([
      { creatorAgentId: null },
      { creatorAgentId: 'agent-1' },
    ]);
  });

  it('tells "no agent" from "not filtered"', () => {
    expect(getSelectedOption({}, 'agent', true)).toBeUndefined();
    expect(getSelectedOption({ creatorAgentId: null }, 'agent', true)).toBe('no-agent');
  });

  it("keeps the other column's filter when one is cleared", () => {
    const filter = { creatorAgentId: null, creatorUserId: 'user-1' };
    expect(clearColumnFilter(filter, 'agent', true)).toEqual({ creatorUserId: 'user-1' });
    expect(clearColumnFilter(filter, 'creator', true)).toEqual({ creatorAgentId: null });
    expect(clearColumnFilter({ creatorAgentId: null }, 'creator', false)).toEqual({});
  });
});
