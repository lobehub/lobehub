import { describe, expect, it, vi } from 'vitest';

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({ useActiveWorkspaceId: vi.fn() }));

const { ownAgentOptions } = await import('./useChannelAgentOptions');

describe('the Agents a plain member may add', () => {
  const agents = [
    { id: 'agt_mine', userId: 'user_me' },
    { id: 'agt_colleague', userId: 'user_other' },
  ];
  it('keeps only those the caller created in a workspace', () => {
    expect(ownAgentOptions(agents, { inWorkspace: true, userId: 'user_me' })).toEqual([agents[0]]);
    expect(ownAgentOptions(agents, { inWorkspace: true })).toEqual([]);
  });
  it('keeps every Agent in the personal space, all of them the caller’s own', () => {
    expect(ownAgentOptions(agents, { inWorkspace: false, userId: 'user_me' })).toEqual(agents);
  });
});
