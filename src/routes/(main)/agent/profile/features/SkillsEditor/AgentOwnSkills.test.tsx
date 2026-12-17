import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentOwnSkills from './AgentOwnSkills';

const owned = vi.hoisted(() => ({
  error: undefined as unknown,
  list: [] as
    | { description: string; id: string; identifier: string; latestVersion: number; name: string }[]
    | undefined,
  revalidate: vi.fn(),
}));
const documents = vi.hoisted(() => ({ list: [] as unknown[] | undefined }));
const access = vi.hoisted(() => ({ canEdit: true, canManage: true }));
const openDetailMock = vi.hoisted(() => vi.fn());
const promoteMock = vi.hoisted(() => vi.fn());
const navigateMock = vi.hoisted(() => vi.fn());

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('~base-ui-stubs')).baseUiStubs,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/store/agentOwnedSkill', () => ({
  agentOwnedSkillActions: {
    useFetchSkillList: () => ({ error: owned.error, revalidate: owned.revalidate }),
  },
  agentOwnedSkillSelectors: { getSkillList: () => () => owned.list },
  useAgentOwnedSkillStore: (selector: (state: unknown) => unknown) => selector({}),
}));

vi.mock('@/store/agentDocument', () => ({
  agentDocumentActions: { useFetchDocumentList: () => ({ error: undefined }) },
  agentDocumentSelectors: { getDocumentList: () => () => documents.list },
  useAgentDocumentStore: (selector: (state: unknown) => unknown) => selector({}),
}));

vi.mock('@/features/AgentOwnedSkillModal/loader', () => ({
  openAgentOwnedSkillModal: openDetailMock,
  openPromoteAgentOwnedSkillModal: promoteMock,
}));

vi.mock('@/features/Conversation/WorkingSidebar/ResourcesSection/useCanManageUserSkills', () => ({
  useCanManageAgentOwnedSkills: () => access.canManage,
  useCanManageUserSkills: () => access.canEdit,
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => undefined,
}));

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => navigateMock,
}));

const ownedSkill = {
  description: 'Builds the weekly report',
  id: 'owned-1',
  identifier: 'agent-skills:weekly-report',
  latestVersion: 3,
  name: 'weekly-report',
};

const bundle = {
  description: 'Use for YouTube comments',
  documentId: 'bundle-doc',
  filename: 'youtube-comments',
  id: 'bundle-row',
  isSkillBundle: true,
  isSkillIndex: false,
  parentId: null,
  title: 'YouTube Comments',
};
const index = {
  documentId: 'index-doc',
  id: 'index-row',
  isSkillBundle: false,
  isSkillIndex: true,
  parentId: 'bundle-doc',
  title: 'SKILL.md',
};

describe('AgentOwnSkills', () => {
  beforeEach(() => {
    owned.error = undefined;
    owned.list = [];
    owned.revalidate.mockReset();
    documents.list = [];
    access.canEdit = true;
    access.canManage = true;
    openDetailMock.mockReset();
    promoteMock.mockReset();
    navigateMock.mockReset();
  });

  it('lists registry and document skills; a registry row opens its detail', () => {
    owned.list = [ownedSkill];
    documents.list = [bundle, index];
    render(<AgentOwnSkills agentId="agent-1" />);

    expect(screen.getByText('skillScope.agentGroupTitle')).toBeInTheDocument();
    expect(screen.getByText('v3')).toBeInTheDocument();

    fireEvent.click(screen.getByText('weekly-report'));
    expect(openDetailMock).toHaveBeenCalledWith({
      agentId: 'agent-1',
      skillId: 'owned-1',
      title: 'weekly-report',
    });

    fireEvent.click(screen.getByText('YouTube Comments'));
    expect(navigateMock).toHaveBeenCalledWith(expect.stringContaining('index-doc'));
  });

  it('shows the empty state, or nothing when asked to hide it', () => {
    const { unmount } = render(<AgentOwnSkills agentId="agent-1" />);
    expect(screen.getByText('skillScope.agentEmpty')).toBeInTheDocument();
    unmount();

    const { container } = render(<AgentOwnSkills hideWhenEmpty agentId="agent-1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('offers a retry when the registry skills fail to load', () => {
    owned.list = undefined;
    owned.error = new Error('boom');
    render(<AgentOwnSkills hideWhenEmpty agentId="agent-1" />);

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(owned.revalidate).toHaveBeenCalled();
  });
});
