/**
 * @vitest-environment happy-dom
 */
import { AccordionRoot } from '@lobehub/ui';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import Skill, { buildAgentSkillPath, getActiveAgentSkillId } from './index';

const pushMock = vi.hoisted(() => vi.fn());
const switchTopicMock = vi.hoisted(() => vi.fn());
const locationMock = vi.hoisted(() => ({ pathname: '/agent/agt_1' }));
const listMock = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock('@/hooks/useQueryRoute', () => ({ useQueryRoute: () => ({ push: pushMock }) }));
vi.mock('@/hooks/useActiveLocation', () => ({ useActiveLocation: () => locationMock }));
vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => undefined,
}));
vi.mock('@/features/Conversation/WorkingSidebar/ResourcesSection/useCanManageUserSkills', () => ({
  useCanManageUserSkills: () => true,
}));
vi.mock('@/features/AgentOwnedSkillModal/useAgentOwnedSkillMenu', () => ({
  useAgentOwnedSkillMenu: () => ({ buildMenuItems: () => [] }),
}));
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) => selector({ switchTopic: switchTopicMock }),
}));
vi.mock('@/store/agentOwnedSkill', () => ({
  agentOwnedSkillActions: { useFetchSkillList: () => ({}) },
  agentOwnedSkillSelectors: { getSkillList: () => () => listMock.value },
  useAgentOwnedSkillStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/features/NavPanel/components/NavItem', () => ({
  default: ({
    active,
    extra,
    href,
    onClick,
    title,
  }: {
    active?: boolean;
    extra?: ReactNode;
    href?: string;
    onClick?: () => void;
    title: string;
  }) => (
    <button data-active={String(!!active)} data-href={href} type="button" onClick={onClick}>
      {title}
      {extra}
    </button>
  ),
}));

const renderSkill = () =>
  render(
    <AccordionRoot value={['skill']}>
      <Skill agentId="agt_1" itemKey="skill" />
    </AccordionRoot>,
  );

const skills = [
  { id: 'skill-1', latestVersion: 3, name: 'lobot-ios-release-notes' },
  { id: 'skill-2', latestVersion: 1, name: 'weekly-report' },
];

describe('AgentSidebar Skill group', () => {
  beforeEach(() => {
    pushMock.mockReset();
    switchTopicMock.mockReset();
    locationMock.pathname = '/agent/agt_1';
    listMock.value = skills;
  });

  it('stays out of the sidebar while the list loads or when the agent owns no skill', () => {
    listMock.value = undefined;
    const { container, rerender } = renderSkill();
    expect(container.textContent).toBe('');

    listMock.value = [];
    rerender(
      <AccordionRoot value={['skill']}>
        <Skill agentId="agt_1" itemKey="skill" />
      </AccordionRoot>,
    );
    expect(container.textContent).toBe('');
  });

  it('lists each own skill with its version and opens its page on click', () => {
    renderSkill();

    const row = screen.getByRole('button', { name: /lobot-ios-release-notes/ });
    expect(row.textContent).toContain('v3');
    expect(row.dataset.href).toBe('/agent/agt_1/skills/skill-1');

    fireEvent.click(row);
    expect(switchTopicMock).toHaveBeenCalledWith(null, { skipRefreshMessage: true });
    expect(pushMock).toHaveBeenCalledWith('/agent/agt_1/skills/skill-1');
  });

  it('lights the row whose page is open', () => {
    locationMock.pathname = '/lobehub/agent/agt_1/skills/skill-2';
    renderSkill();

    expect(screen.getByRole('button', { name: /weekly-report/ }).dataset.active).toBe('true');
    expect(screen.getByRole('button', { name: /lobot-ios-release-notes/ }).dataset.active).toBe(
      'false',
    );
  });
});

describe('agent skill paths', () => {
  it('reads the skill id from workspace-prefixed and bare agent URLs only', () => {
    expect(getActiveAgentSkillId('/agent/agt_1/skills/skill-1')).toBe('skill-1');
    expect(getActiveAgentSkillId('/lobehub/agent/agt_1/skills/skill-1')).toBe('skill-1');
    expect(getActiveAgentSkillId('/agent/agt_1/skills')).toBeUndefined();
    expect(getActiveAgentSkillId('/skills/skill-1')).toBeUndefined();
  });

  it('builds the agent-scoped skill path', () => {
    expect(buildAgentSkillPath('agt_1', 'skill-1')).toBe('/agent/agt_1/skills/skill-1');
  });
});
