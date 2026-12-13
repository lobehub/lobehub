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

vi.mock('@/business/client/hooks/useWorkspaceMembers', () => ({
  useWorkspaceMembers: () => [
    { user: { avatar: null, fullName: 'Zoe' }, userId: 'user-zoe' },
    { user: { avatar: null, fullName: 'Ben' }, userId: 'user-ben' },
  ],
}));

const row = (
  agentId: string,
  agentName: string | null,
  id: string,
  name: string,
  agentUserId = 'user-zoe',
) => ({
  agentAvatar: null,
  agentBackgroundColor: null,
  agentId,
  agentName,
  agentTitle: null,
  agentUserId,
  description: `${name} description`,
  id,
  name,
  updatedAt: new Date(),
});

const renderAt = (
  path: string,
  filter: { agentId?: string; groupBy?: 'agent' | 'none' | 'user'; keyword?: string } = {},
) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/skills/:id"
          element={
            <SkillList
              agentId={filter.agentId}
              groupBy={filter.groupBy ?? 'none'}
              keyword={filter.keyword ?? ''}
            />
          }
        />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  swr.data = undefined;
  swr.error = undefined;
  swr.isLoading = false;
});

describe('AgentOwnedSkill sidebar list', () => {
  it('lists every skill with its agent avatar and links each to its page', () => {
    swr.data = [
      row('agent-a', 'Ada', 'skill-1', 'weekly-report'),
      row('agent-a', 'Ada', 'skill-2', 'triage'),
      row('agent-b', null, 'skill-3', 'release-notes'),
    ];

    renderAt('/skills/skill-2');

    expect(screen.getAllByTitle('Ada')).toHaveLength(2);
    expect(screen.getByTitle('untitledAgent')).toBeInTheDocument();
    expect(screen.getByText('release-notes').closest('a')).toHaveAttribute(
      'href',
      '/skills/skill-3',
    );
    expect(screen.getByText('weekly-report').closest('a')).toHaveAttribute(
      'href',
      '/skills/skill-1',
    );
  });

  it('shows only the rows the filter keeps', () => {
    swr.data = [
      row('agent-a', 'Ada', 'skill-1', 'weekly-report'),
      row('agent-a', 'Ada', 'skill-2', 'triage'),
      row('agent-b', 'Bob', 'skill-3', 'release-notes'),
    ];

    renderAt('/skills/skill-1', { agentId: 'agent-a', keyword: 'tri' });

    expect(screen.getByText('triage')).toBeInTheDocument();
    expect(screen.queryByText('weekly-report')).not.toBeInTheDocument();
    expect(screen.queryByText('release-notes')).not.toBeInTheDocument();
  });

  it('says so when the filter keeps nothing', () => {
    swr.data = [row('agent-a', 'Ada', 'skill-1', 'weekly-report')];

    renderAt('/skills/skill-1', { keyword: 'nothing-like-this' });

    expect(screen.getByText('agentOwnedSkill.sidebar.noMatch')).toBeInTheDocument();
  });

  it('says so when no agent owns a skill', () => {
    swr.data = [];

    renderAt('/skills/skill-1');

    expect(screen.getByText('agentOwnedSkill.sidebar.empty')).toBeInTheDocument();
  });

  it('sections the skills under their agent, without repeating the agent on each row', () => {
    swr.data = [
      row('agent-a', 'Ada', 'skill-1', 'weekly-report'),
      row('agent-a', 'Ada', 'skill-2', 'triage'),
      row('agent-b', 'Bob', 'skill-3', 'release-notes'),
    ];

    renderAt('/skills/skill-1', { groupBy: 'agent' });

    const text = document.body.textContent ?? '';
    expect(text.indexOf('Ada')).toBeLessThan(text.indexOf('weekly-report'));
    expect(text.indexOf('triage')).toBeLessThan(text.indexOf('Bob'));
    expect(text.indexOf('Bob')).toBeLessThan(text.indexOf('release-notes'));
    // The header names the agent; rows drop their avatar tooltip.
    expect(screen.queryByTitle('Ada')).not.toBeInTheDocument();
  });

  it('sections the skills under the member who created their agent, by name', () => {
    swr.data = [
      row('agent-a', 'Ada', 'skill-1', 'weekly-report', 'user-zoe'),
      row('agent-b', 'Bob', 'skill-2', 'release-notes', 'user-ben'),
      row('agent-c', 'Cat', 'skill-3', 'orphan', 'user-gone'),
    ];

    renderAt('/skills/skill-1', { groupBy: 'user' });

    const text = document.body.textContent ?? '';
    const order = ['Ben', 'release-notes', 'Zoe', 'weekly-report', 'unknownUser', 'orphan'].map(
      (s) => text.indexOf(s),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Under a member, each row still shows which agent owns it.
    expect(screen.getByTitle('Bob')).toBeInTheDocument();
  });
});
