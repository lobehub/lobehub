import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useAgentOwnedSkillMenu } from './useAgentOwnedSkillMenu';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => 'ws-1',
}));

vi.mock('./loader', () => ({
  openAgentOwnedSkillModal: vi.fn(),
  openPromoteAgentOwnedSkillModal: vi.fn(),
}));

const skill = { id: 'skill-1', name: 'weekly-report' };

const menuKeys = (canEdit: boolean) => {
  const { result } = renderHook(() => useAgentOwnedSkillMenu('agent-1', canEdit));
  return result.current
    .buildMenuItems(skill)
    .map((item) => (item && 'key' in item ? item.key : undefined))
    .filter(Boolean);
};

describe('useAgentOwnedSkillMenu', () => {
  it('offers promote and delete to anyone with edit access to the agent', () => {
    expect(menuKeys(true)).toEqual(['details', 'promote', 'delete']);
  });

  it('offers only the details without edit access', () => {
    expect(menuKeys(false)).toEqual(['details']);
  });
});
