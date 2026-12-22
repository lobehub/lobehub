import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentOwnedSkillDetailHeader from './DetailHeader';
import { createDetailViewStore } from './viewStore';

const detail = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('~base-ui-stubs')).baseUiStubs,
}));

vi.mock('@/store/agentOwnedSkill', () => ({
  agentOwnedSkillSelectors: { getSkillDetail: () => () => detail.current },
  useAgentOwnedSkillStore: (selector: (s: unknown) => unknown) => selector({}),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
  }),
}));

const skill = {
  id: 'skill-1',
  latestVersion: 2,
  name: 'material-duplicate-check',
  title: '物料查重',
  versions: [{ id: 'v2' }, { id: 'v1' }],
};

const renderHeader = (viewStore = createDetailViewStore()) => {
  render(
    <AgentOwnedSkillDetailHeader
      agentId={'agent-1'}
      fallbackTitle={'material-duplicate-check'}
      skillId={'skill-1'}
      viewStore={viewStore}
    />,
  );
  return viewStore;
};

beforeEach(() => {
  detail.current = skill;
});

describe('AgentOwnedSkillDetailHeader', () => {
  it('shows the readable title with the slug as a hint', () => {
    renderHeader();

    expect(screen.getByText('物料查重')).toBeInTheDocument();
    expect(screen.getByText('material-duplicate-check')).toBeInTheDocument();
  });

  it('shows only the slug when the skill has no title', () => {
    detail.current = { ...skill, title: null };
    renderHeader();

    expect(screen.getAllByText('material-duplicate-check')).toHaveLength(1);
  });

  it('switches the body between the content and the version history', () => {
    const viewStore = renderHeader();

    fireEvent.click(screen.getByText('agentOwnedSkill.detail.tab.versions:2'));
    expect(viewStore.getState().view).toBe('versions');

    fireEvent.click(screen.getByText('agentOwnedSkill.detail.backToContent'));
    expect(viewStore.getState().view).toBe('content');
  });

  it('holds the history button back until the detail loads', () => {
    detail.current = undefined;
    renderHeader();

    expect(screen.getByText('material-duplicate-check')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
