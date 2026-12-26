import { beforeEach, describe, expect, it, vi } from 'vitest';

import { agentSkillPageLoader } from './skillPageLoader';

const mocks = vi.hoisted(() => ({
  preHydrateDocumentList: vi.fn(async () => true),
  preHydrateSkillPage: vi.fn(async () => {}),
}));

vi.mock('@/store/agentDocument', () => ({
  agentDocumentActions: { preHydrateDocumentList: mocks.preHydrateDocumentList },
}));
vi.mock('@/store/agentOwnedSkill', () => ({
  agentOwnedSkillActions: { preHydrateSkillPage: mocks.preHydrateSkillPage },
}));

beforeEach(() => vi.clearAllMocks());

describe('agentSkillPageLoader', () => {
  it('seeds the sidebar lists and the skill the URL opens', async () => {
    await expect(
      agentSkillPageLoader({ params: { aid: 'agent-1', skillId: 'skill-1' } }),
    ).resolves.toBeNull();

    expect(mocks.preHydrateDocumentList).toHaveBeenCalledWith('agent-1');
    expect(mocks.preHydrateSkillPage).toHaveBeenCalledWith({
      agentId: 'agent-1',
      skillId: 'skill-1',
    });
  });

  it('never holds the route on a stalled storage read', async () => {
    vi.useFakeTimers();
    mocks.preHydrateSkillPage.mockImplementationOnce(() => new Promise<void>(() => {}));

    const pending = agentSkillPageLoader({ params: { aid: 'agent-1', skillId: 'skill-1' } });
    await vi.advanceTimersByTimeAsync(100);

    await expect(pending).resolves.toBeNull();
    vi.useRealTimers();
  });
});
