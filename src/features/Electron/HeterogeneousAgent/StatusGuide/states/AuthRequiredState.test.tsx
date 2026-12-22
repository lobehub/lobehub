/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { HETEROGENEOUS_AGENT_GUIDE_CONFIG } from '../config';
import AuthRequiredState from './AuthRequiredState';

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isDesktop: false,
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: { name?: string }) => (params?.name ? `${key}:${params.name}` : key),
  }),
}));

describe('AuthRequiredState on the web', () => {
  it('gives the Claude Code token steps only to Claude Code', () => {
    render(
      <AuthRequiredState
        config={HETEROGENEOUS_AGENT_GUIDE_CONFIG['claude-code']}
        variant="inline"
      />,
    );
    expect(screen.getByText('cliAuthGuide.cloudAfterUpdate')).toBeTruthy();
  });

  it('names Codex, not Claude Code, when Codex rejects its cloud credential', () => {
    const config = HETEROGENEOUS_AGENT_GUIDE_CONFIG.codex;
    render(<AuthRequiredState config={config} variant="inline" />);
    expect(screen.getByText(`cliAuthGuide.cloudAfterUpdateOther:${config.title}`)).toBeTruthy();
    expect(screen.queryByText('cliAuthGuide.cloudAfterUpdate')).toBeNull();
  });
});
