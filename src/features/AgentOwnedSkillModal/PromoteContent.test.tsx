import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PromoteAgentOwnedSkillContent from './PromoteContent';

const promoteSkill = vi.hoisted(() => vi.fn());
const close = vi.hoisted(() => vi.fn());

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('~base-ui-stubs')).baseUiStubs,
  toast: { error: vi.fn(), success: vi.fn() },
  useModalContext: () => ({ close }),
}));

vi.mock('@/store/agentOwnedSkill', () => ({
  agentOwnedSkillActions: { promoteSkill },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const renderDialog = () =>
  render(
    <PromoteAgentOwnedSkillContent
      agentId={'agent-1'}
      inWorkspace={false}
      name={'weekly-report'}
      skillId={'skill-1'}
    />,
  );

beforeEach(() => {
  promoteSkill.mockReset();
  close.mockReset();
});

describe('PromoteAgentOwnedSkillContent', () => {
  it('explains a FORBIDDEN refusal and stops offering the retry', async () => {
    promoteSkill.mockRejectedValue(
      Object.assign(new Error('Only the creator...'), { data: { code: 'FORBIDDEN' } }),
    );
    renderDialog();

    fireEvent.click(screen.getByText('agentOwnedSkill.promote.action'));

    expect(await screen.findByText('agentOwnedSkill.promote.forbidden')).toBeInTheDocument();
    expect(screen.getByText('agentOwnedSkill.promote.action').closest('button')).toBeDisabled();
    expect(close).not.toHaveBeenCalled();
  });

  it('explains a library name clash and keeps the retry', async () => {
    promoteSkill.mockRejectedValue(
      Object.assign(new Error('taken'), { data: { code: 'CONFLICT' } }),
    );
    renderDialog();

    fireEvent.click(screen.getByText('agentOwnedSkill.promote.action'));

    expect(await screen.findByText('agentOwnedSkill.promote.nameTaken')).toBeInTheDocument();
    expect(screen.getByText('agentOwnedSkill.promote.action').closest('button')).not.toBeDisabled();
  });

  it('stores the skill private outside a workspace and closes on success', async () => {
    promoteSkill.mockResolvedValue(undefined);
    renderDialog();

    fireEvent.click(screen.getByText('agentOwnedSkill.promote.action'));

    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(promoteSkill).toHaveBeenCalledWith({
      agentId: 'agent-1',
      skillId: 'skill-1',
      visibility: 'private',
    });
  });
});
