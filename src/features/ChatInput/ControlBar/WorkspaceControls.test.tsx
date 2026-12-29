/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import WorkspaceControls from './WorkspaceControls';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('@/features/ChatInput/hooks/useChatInputResourceAccess', () => ({
  useChatInputResourceAccess: () => ({
    canConfigureResource: true,
    canUseResource: true,
  }),
}));

vi.mock('./useWorkspaceSurface', () => ({
  useWorkspaceSurface: () => ['workingDirectory'],
}));

vi.mock('./DeviceSwitcher', () => ({
  default: () => <div data-testid="device-switcher" />,
}));

vi.mock('./WorkingDirectorySection', () => ({
  default: () => <div data-testid="working-directory" />,
}));

vi.mock('./CloudRepoSwitcher', () => ({
  default: () => <div data-testid="cloud-repo" />,
}));

vi.mock('./SandboxStorageSection', () => ({
  default: () => <div data-testid="sandbox-storage" />,
}));

describe('WorkspaceControls wake hints', () => {
  it('hides workspace surfaces and shows the default wake hint while the Hand cloud machine wakes', () => {
    render(
      <WorkspaceControls
        alwaysShowWorkspace
        deviceWaking
        agentId="agent-1"
        brainWakeLabel="Waking up Brain…"
      />,
    );

    expect(screen.getByTestId('device-switcher')).toBeTruthy();
    expect(screen.queryByTestId('working-directory')).toBeNull();
    expect(screen.getByText('platformAgent.deviceGuard.waking.title')).toBeTruthy();
    expect(screen.queryByText('Waking up Brain…')).toBeNull();
  });

  it('keeps Hand workspace surfaces usable and shows the Brain wake hint beside them in split mode', () => {
    render(
      <WorkspaceControls
        alwaysShowWorkspace
        agentId="agent-1"
        brainWakeLabel="Waking up 云设备 #2-2C2G…"
        deviceWaking={false}
      />,
    );

    expect(screen.getByTestId('device-switcher')).toBeTruthy();
    expect(screen.getByTestId('working-directory')).toBeTruthy();
    expect(screen.getByText('Waking up 云设备 #2-2C2G…')).toBeTruthy();
  });
});
