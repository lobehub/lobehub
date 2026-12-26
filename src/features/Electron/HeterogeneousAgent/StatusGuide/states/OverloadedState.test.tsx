/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { HETEROGENEOUS_AGENT_GUIDE_CONFIG } from '../config';
import OverloadedState from './OverloadedState';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const config = HETEROGENEOUS_AGENT_GUIDE_CONFIG['claude-code'];
const autoRetry = {
  attempt: 1,
  maxAttempts: 3,
  onCancel: () => {},
  onRetryNow: () => {},
  secondsLeft: 5,
};

describe('OverloadedState', () => {
  it('blames the network, not the provider, when the connection dropped', () => {
    const error = {
      code: 'overloaded',
      details: { kind: 'network_drop' },
      message: 'API Error: Unable to connect to API (ECONNRESET)',
    };
    render(<OverloadedState config={config} error={error} variant="inline" />);

    expect(screen.getByText('cliOverloadedGuide.network.title')).toBeTruthy();
    expect(screen.getByText('cliOverloadedGuide.network.desc')).toBeTruthy();
    expect(screen.getByText('cliOverloadedGuide.network.retryHint')).toBeTruthy();
    expect(screen.queryByText('cliOverloadedGuide.title')).toBeNull();
  });

  it('uses the network copy while auto-retrying a dropped connection', () => {
    const error = { code: 'overloaded', details: { kind: 'network_drop' }, message: 'ECONNRESET' };
    render(
      <OverloadedState autoRetry={autoRetry} config={config} error={error} variant="inline" />,
    );

    expect(screen.getByText('cliOverloadedGuide.network.autoRetry.title')).toBeTruthy();
    expect(screen.getByText('cliOverloadedGuide.network.autoRetry.status')).toBeTruthy();
  });

  it.each(['server_overloaded', 'server_throttle', undefined])(
    'keeps the busy-provider copy for kind %s',
    (kind) => {
      const error = {
        code: 'overloaded',
        ...(kind ? { details: { kind } } : {}),
        message: 'API Error: 529 Overloaded.',
      };
      render(<OverloadedState config={config} error={error} variant="inline" />);

      expect(screen.getByText('cliOverloadedGuide.title')).toBeTruthy();
      expect(screen.queryByText('cliOverloadedGuide.network.title')).toBeNull();
    },
  );
});
