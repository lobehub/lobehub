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

const menuKeys = (access: { canEdit: boolean; canManage: boolean }) => {
  const { result } = renderHook(() => useAgentOwnedSkillMenu('agent-1', access));
  return result.current
    .buildMenuItems(skill)
    .map((item) => (item && 'key' in item ? item.key : undefined))
    .filter(Boolean);
};

describe('useAgentOwnedSkillMenu', () => {
  it('lets a member with edit access delete, but not promote', () => {
    expect(menuKeys({ canEdit: true, canManage: false })).toEqual(['details', 'delete']);
  });

  it('offers promote and delete to whoever manages the agent', () => {
    expect(menuKeys({ canEdit: true, canManage: true })).toEqual(['details', 'promote', 'delete']);
  });

  it('offers only the details without edit access', () => {
    expect(menuKeys({ canEdit: false, canManage: false })).toEqual(['details']);
  });
});
