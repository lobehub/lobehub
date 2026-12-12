import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resetSkillScopes } from '@/features/SkillsList/SkillScopeSwitch';

import SkillsEditor from './index';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (state: { activeAgentId: string }) => unknown) =>
    selector({ activeAgentId: 'agent-1' }),
}));

vi.mock('@/features/ProfileEditor/AgentUserTools', () => ({
  default: () => <div data-testid="library-skills" />,
}));

vi.mock('./AgentOwnSkills', () => ({
  default: ({ agentId, hideWhenEmpty }: { agentId: string; hideWhenEmpty?: boolean }) => (
    <div data-hide-when-empty={String(!!hideWhenEmpty)} data-testid={`own-skills-${agentId}`} />
  ),
}));

const scopeButton = (name: string) => screen.getByRole('button', { name });

describe('SkillsEditor scope switch', () => {
  beforeEach(() => {
    resetSkillScopes();
  });

  it('shows the agent own skills first, then the library skills, under All by default', () => {
    render(<SkillsEditor />);

    expect(scopeButton('skillScope.all')).toHaveAttribute('aria-pressed', 'true');
    const own = screen.getByTestId('own-skills-agent-1');
    const library = screen.getByTestId('library-skills');
    // An agent without skills of its own adds no empty block to "All".
    expect(own).toHaveAttribute('data-hide-when-empty', 'true');
    expect(own.compareDocumentPosition(library) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('lists only the agent own skills under This agent, with their empty state', () => {
    render(<SkillsEditor />);
    fireEvent.click(scopeButton('skillScope.agent'));

    expect(screen.getByTestId('own-skills-agent-1')).toHaveAttribute(
      'data-hide-when-empty',
      'false',
    );
    expect(screen.queryByTestId('library-skills')).not.toBeInTheDocument();
  });

  it('lists only the library skills under Others and remembers the choice', () => {
    const { unmount } = render(<SkillsEditor />);
    fireEvent.click(scopeButton('skillScope.other'));

    expect(screen.getByTestId('library-skills')).toBeInTheDocument();
    expect(screen.queryByTestId('own-skills-agent-1')).not.toBeInTheDocument();
    unmount();

    render(<SkillsEditor />);
    expect(scopeButton('skillScope.other')).toHaveAttribute('aria-pressed', 'true');
  });
});
