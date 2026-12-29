import { HIDDEN_BRAIN_DEVICE_ROLE, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { describe, expect, it, vi } from 'vitest';

import { assertDeviceNotHiddenBrain, assertDeviceOperable } from './guards';

describe('assertDeviceOperable (hidden coding-plan Brain lockdown)', () => {
  const hiddenBrainRow = {
    deviceId: 'dev_brain_1',
    identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
    metadata: { role: HIDDEN_BRAIN_DEVICE_ROLE, source: 'coding-plan' },
    userId: 'user_1',
    visibility: 'public',
  };

  it('forbids personal-scope terminal/file/exec operations on a hidden Brain device', async () => {
    const deviceModel = {
      findPersonalByDeviceId: vi.fn().mockResolvedValue(hiddenBrainRow),
    } as any;

    await expect(
      assertDeviceOperable({ deviceModel, userId: 'user_1' }, 'dev_brain_1', 'open a terminal'),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('allows personal-scope operations on regular managed or own devices', async () => {
    const deviceModel = {
      findPersonalByDeviceId: vi.fn().mockResolvedValue({
        deviceId: 'dev_regular',
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        metadata: { source: 'coding-plan' },
        userId: 'user_1',
      }),
    } as any;

    await expect(
      assertDeviceOperable({ deviceModel, userId: 'user_1' }, 'dev_regular', 'open a terminal'),
    ).resolves.toMatchObject({ deviceId: 'dev_regular' });
  });

  it('forbids workspace-scope operations on a hidden Brain device even for workspace owners', async () => {
    const deviceModel = {
      findWorkspaceDeviceById: vi.fn().mockResolvedValue(hiddenBrainRow),
    } as any;

    await expect(
      assertDeviceOperable(
        { deviceModel, userId: 'user_1', workspaceId: 'ws_1', workspaceRole: 'owner' },
        'dev_brain_1',
        'open a terminal',
      ),
    ).rejects.toThrow(TRPCError);
  });

  it('rejects hidden Brain devices via assertDeviceNotHiddenBrain in both personal and workspace scopes', async () => {
    const deviceModel = {
      findPersonalByDeviceId: vi.fn().mockResolvedValue(hiddenBrainRow),
      findWorkspaceDeviceById: vi.fn().mockResolvedValue(hiddenBrainRow),
    } as any;

    await expect(assertDeviceNotHiddenBrain({ deviceModel }, 'dev_brain_1')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    await expect(
      assertDeviceNotHiddenBrain({ deviceModel, workspaceId: 'ws_1' }, 'dev_brain_1'),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('allows regular devices via assertDeviceNotHiddenBrain', async () => {
    const regularRow = {
      deviceId: 'dev_regular',
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      metadata: { source: 'coding-plan' },
      userId: 'user_1',
    };
    const deviceModel = {
      findPersonalByDeviceId: vi.fn().mockResolvedValue(regularRow),
      findWorkspaceDeviceById: vi.fn().mockResolvedValue(regularRow),
    } as any;

    await expect(
      assertDeviceNotHiddenBrain({ deviceModel }, 'dev_regular'),
    ).resolves.toBeUndefined();
    await expect(
      assertDeviceNotHiddenBrain({ deviceModel, workspaceId: 'ws_1' }, 'dev_regular'),
    ).resolves.toBeUndefined();
  });
});
