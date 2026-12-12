import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import SkillList from './SkillList';

const swr = vi.hoisted(() => ({
  data: undefined as unknown,
  error: undefined as unknown,
  isLoading: false,
}));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('~base-ui-stubs')).baseUiStubs,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/libs/swr', () => ({
  useClientDataSWR: () => ({ ...swr, mutate: vi.fn() }),
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => null,
}));

const row = (agentId: string, agentName: string | null, id: string, name: string) => ({
  agentAvatar: null,
  agentBackgroundColor: null,
  agentId,
  agentName,
  agentTitle: null,
  description: `${name} description`,
  id,
  name,
  updatedAt: new Date(),
});

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<SkillList />} path="/skills/:id" />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  swr.data = undefined;
  swr.error = undefined;
  swr.isLoading = false;
});

describe('AgentOwnedSkill sidebar list', () => {
  it('lists every skill under its agent and links each to its page', () => {
    swr.data = [
      row('agent-a', 'Ada', 'skill-1', 'weekly-report'),
      row('agent-a', 'Ada', 'skill-2', 'triage'),
      row('agent-b', null, 'skill-3', 'release-notes'),
    ];

    renderAt('/skills/skill-2');

    expect(screen.getByText('Ada')).toBeInTheDocument();
    expect(screen.getByText('untitledAgent')).toBeInTheDocument();
    expect(screen.getByText('release-notes').closest('a')).toHaveAttribute(
      'href',
      '/skills/skill-3',
    );
    expect(screen.getByText('weekly-report').closest('a')).toHaveAttribute(
      'href',
      '/skills/skill-1',
    );
  });

  it('says so when no agent owns a skill', () => {
    swr.data = [];

    renderAt('/skills/skill-1');

    expect(screen.getByText('agentOwnedSkill.sidebar.empty')).toBeInTheDocument();
  });
});
