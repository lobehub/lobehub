import { describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import PhoneUseService from '../phoneUseSrv';

const createMockApp = ({
  permissionOpen = vi.fn().mockResolvedValue(true),
  runCommand = vi.fn(),
} = {}) =>
  ({
    getService: vi.fn().mockReturnValue({ runCommand }),
    permissionGuide: { open: permissionOpen },
  }) as unknown as App;

describe('PhoneUseService', () => {
  it('delegates actions to AuvService and returns structured output', async () => {
    const runCommand = vi.fn().mockResolvedValue({
      argv: ['invoke', 'permission.probe', '--no-overlay'],
      exitCode: 0,
      output: {
        result: {
          accessibility: 'granted',
          automation_to_system_events: 'granted',
          screen_recording: 'granted',
        },
      },
    });
    const app = createMockApp({ runCommand });
    const service = new PhoneUseService(app, {
      appExists: vi.fn().mockResolvedValue(true),
      platform: 'darwin',
    });

    runCommand.mockResolvedValueOnce({
      argv: ['invoke', 'permission.probe', '--no-overlay'],
      exitCode: 0,
      output: {
        result: {
          accessibility: 'granted',
          automation_to_system_events: 'granted',
          screen_recording: 'granted',
        },
      },
    });
    runCommand.mockResolvedValueOnce({
      argv: ['invoke', 'window.list', '--no-overlay'],
      exitCode: 0,
      output: { result: [] },
    });

    const result = await service.call('getStatus');
    expect(result.ok).toBe(true);
    expect((result.data as { status: string }).status).toBe('mirror_not_running');
  });

  it('opens the native macOS PermissionGuide when connect finds missing permissions', async () => {
    const permissionOpen = vi.fn().mockResolvedValue(true);
    const runCommand = vi.fn().mockResolvedValue({
      argv: ['invoke', 'permission.probe', '--no-overlay'],
      exitCode: 0,
      output: {
        result: {
          accessibility: 'granted',
          automation_to_system_events: 'granted',
          screen_recording: 'denied',
        },
      },
    });
    const app = createMockApp({ permissionOpen, runCommand });
    const service = new PhoneUseService(app, {
      appExists: vi.fn().mockResolvedValue(true),
      platform: 'darwin',
    });

    const result = await service.call('connect');
    expect(result.ok).toBe(true);
    expect(result.missingPermissions).toEqual(['screen']);
    expect(permissionOpen).toHaveBeenCalledWith('screen');
  });
});
