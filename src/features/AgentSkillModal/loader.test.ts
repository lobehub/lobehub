import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openAgentSkillModal } from './loader';

const mocks = vi.hoisted(() => ({
  createAgentSkillModal: vi.fn(),
  openAgentOwnedSkillModal: vi.fn(),
}));

vi.mock('.', () => ({ createAgentSkillModal: mocks.createAgentSkillModal }));

vi.mock('@/features/AgentOwnedSkillModal/loader', () => ({
  openAgentOwnedSkillModal: mocks.openAgentOwnedSkillModal,
}));

describe('openAgentSkillModal', () => {
  beforeEach(() => {
    mocks.createAgentSkillModal.mockReset();
    mocks.openAgentOwnedSkillModal.mockReset();
  });

  it('opens a skill registry id in the registry viewer, not the document-backed modal', async () => {
    await openAgentSkillModal({ agentDocumentId: 'skl_abc', agentId: 'agent-1', title: 'Notes' });

    expect(mocks.openAgentOwnedSkillModal).toHaveBeenCalledWith({
      agentId: 'agent-1',
      skillId: 'skl_abc',
      title: 'Notes',
    });
    expect(mocks.createAgentSkillModal).not.toHaveBeenCalled();
  });

  it('keeps legacy agent-document skills in the document-backed modal', async () => {
    const options = {
      agentDocumentId: '7f9c2a4e-1b2d-4c3e-9f8a-0123456789ab',
      agentId: 'agent-1',
      title: 'Legacy',
    };

    await openAgentSkillModal(options);

    expect(mocks.createAgentSkillModal).toHaveBeenCalledWith(options);
    expect(mocks.openAgentOwnedSkillModal).not.toHaveBeenCalled();
  });
});
