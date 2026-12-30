import { describe, expect, it, vi } from 'vitest';

import { useUserStore } from '@/store/user';

import { persistWorkspaceDeviceOverrides } from './localTarget';
import type { ConnectableProvider } from './providers';

describe('persistWorkspaceDeviceOverrides', () => {
  it('writes local and platform overrides into workspace user preferences', async () => {
    const updateWorkspaceUserPreference = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(useUserStore, 'getState').mockReturnValue({
      updateWorkspaceUserPreference,
      workspaceUserPreference: {
        agentDeviceOverrides: {
          'agt-existing': { boundDeviceId: 'dev-old', executionTarget: 'device' },
        },
      },
    } as any);

    await persistWorkspaceDeviceOverrides(
      [
        {
          agentId: 'agt-cli',
          provider: { kind: 'cli', title: 'Codex', type: 'codex' } as ConnectableProvider,
        },
        {
          agentId: 'agt-platform',
          provider: {
            kind: 'external',
            title: 'OpenClaw',
            type: 'openclaw',
          } as ConnectableProvider,
        },
      ],
      'dev-local',
    );

    expect(updateWorkspaceUserPreference).toHaveBeenCalledWith({
      agentDeviceOverrides: {
        'agt-cli': { boundDeviceId: 'dev-local', executionTarget: 'local' },
        'agt-existing': { boundDeviceId: 'dev-old', executionTarget: 'device' },
        'agt-platform': { boundDeviceId: 'dev-local', executionTarget: 'device' },
      },
    });
  });

  it('propagates persistence failures instead of silently swallowing them', async () => {
    const updateWorkspaceUserPreference = vi.fn().mockRejectedValue(new Error('save failed'));
    vi.spyOn(useUserStore, 'getState').mockReturnValue({
      updateWorkspaceUserPreference,
      workspaceUserPreference: {},
    } as any);

    await expect(
      persistWorkspaceDeviceOverrides(
        [
          {
            agentId: 'agt-cli',
            provider: { kind: 'cli', title: 'Codex', type: 'codex' } as ConnectableProvider,
          },
        ],
        'dev-local',
      ),
    ).rejects.toThrow('save failed');
  });
});
