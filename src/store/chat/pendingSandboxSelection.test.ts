import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  consumePendingSandboxSelection,
  getPendingSandboxSelection,
  resolvePendingSandboxSelection,
  seedPendingSandboxSelection,
  setPendingSandboxSelection,
  setSandboxDefaultSelection,
  setSandboxTemporaryDefaultSelection,
  subscribePendingSandboxSelection,
  toSandboxTopicMetadata,
} from './pendingSandboxSelection';

const mocks = vi.hoisted(() => ({
  cachedEntitlement: undefined as { entitled: boolean } | undefined,
  getEntitlement: vi.fn(),
}));

vi.mock('@/services/sandboxStorage', () => ({
  sandboxStorageService: { getEntitlement: mocks.getEntitlement },
}));

vi.mock('@/store/sandbox', () => ({
  sandboxSelectors: { entitlement: () => mocks.cachedEntitlement },
  useSandboxStore: { getState: () => ({}) },
}));

describe('pendingSandboxSelection', () => {
  it('notifies a subscriber on set and on consume — a second reader must move too', () => {
    // Two components read this: the switch that writes and the chip that only
    // reads. A Map cannot tell React it changed, so a write that told only its
    // own component left the chip on the old value.
    const listener = vi.fn();
    const unsubscribe = subscribePendingSandboxSelection(listener);

    setPendingSandboxSelection('agent-1', { mode: 'persistent' });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getPendingSandboxSelection('agent-1')).toEqual({ mode: 'persistent' });

    consumePendingSandboxSelection('agent-1');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(getPendingSandboxSelection('agent-1')).toBeUndefined();

    unsubscribe();
    setPendingSandboxSelection('agent-1', { mode: 'ephemeral' });
    expect(listener).toHaveBeenCalledTimes(2);
    consumePendingSandboxSelection('agent-1');
  });

  it('returns a stable value between writes, as useSyncExternalStore requires', () => {
    setPendingSandboxSelection('agent-2', { instanceId: 'i', mode: 'persistent' });
    expect(getPendingSandboxSelection('agent-2')).toBe(getPendingSandboxSelection('agent-2'));
    consumePendingSandboxSelection('agent-2');
  });

  it('carries the environment into the new topic beside the folder it was picked with', () => {
    expect(
      toSandboxTopicMetadata({
        drive: 'personal',
        environmentId: 'env_1',
        mode: 'persistent',
        workingDirectory: 'app',
      }),
    ).toMatchObject({
      sandboxDrive: 'personal',
      sandboxEnvironmentId: 'env_1',
      sandboxWorkingDirectory: 'app',
    });
    expect(toSandboxTopicMetadata(undefined)).toBeUndefined();
  });

  // An explicit temporary-sandbox pick serialized to no fields at all, the same
  // as no pick, so a project conversation was given the project's checkout.
  // The server must tell a default the composer filled in from a pick: a
  // project conversation gives the project's checkout the default's place.
  it('marks a seeded default, and not a pick of the same place', () => {
    seedPendingSandboxSelection('agent-seeded', { workingDirectory: '.' });

    expect(toSandboxTopicMetadata(getPendingSandboxSelection('agent-seeded'))).toMatchObject({
      sandboxSeeded: true,
    });
    expect(toSandboxTopicMetadata({ workingDirectory: '.' })).not.toHaveProperty('sandboxSeeded');
  });

  it('marks an explicit temporary-sandbox pick, and only that', () => {
    expect(toSandboxTopicMetadata({})).toMatchObject({ sandboxTemporary: true });
    expect(toSandboxTopicMetadata({ workingDirectory: 'app' })).not.toHaveProperty(
      'sandboxTemporary',
    );
    expect(toSandboxTopicMetadata({ environmentId: 'env_1' })).not.toHaveProperty(
      'sandboxTemporary',
    );
  });

  // The entitlement loads after the composer does. A first message sent while
  // it is still in flight used to be born with no folder — the paid default
  // silently became a temporary sandbox.
  describe('resolvePendingSandboxSelection', () => {
    const root = { workingDirectory: '.' };

    beforeEach(() => {
      mocks.cachedEntitlement = undefined;
      mocks.getEntitlement.mockReset();
    });

    it('settles the default against the server when the entitlement has not loaded', async () => {
      mocks.getEntitlement.mockResolvedValue({ entitled: true });
      setSandboxDefaultSelection('agent-cold', root);

      await expect(resolvePendingSandboxSelection('agent-cold')).resolves.toEqual(root);
      // It becomes the pick, so the transport reading it next sees the same.
      expect(getPendingSandboxSelection('agent-cold')).toEqual(root);

      consumePendingSandboxSelection('agent-cold');
      setSandboxDefaultSelection('agent-cold');
    });

    it('leaves a plan without a drive on the temporary sandbox', async () => {
      mocks.getEntitlement.mockResolvedValue({ entitled: false });
      setSandboxDefaultSelection('agent-free', root);

      await expect(resolvePendingSandboxSelection('agent-free')).resolves.toBeUndefined();
      expect(getPendingSandboxSelection('agent-free')).toBeUndefined();

      setSandboxDefaultSelection('agent-free');
    });

    it('confirms a cached drive before using it for a new topic', async () => {
      mocks.cachedEntitlement = { entitled: true };
      mocks.getEntitlement.mockResolvedValue({ entitled: true });
      setSandboxDefaultSelection('agent-warm', root);

      await expect(resolvePendingSandboxSelection('agent-warm')).resolves.toEqual(root);
      expect(mocks.getEntitlement).toHaveBeenCalledOnce();

      consumePendingSandboxSelection('agent-warm');
      setSandboxDefaultSelection('agent-warm');
    });

    // The cache is persisted: an account that has just upgraded still reads
    // "no drive" until its revalidation lands, so a cached no is confirmed.
    it('confirms a cached negative with the server before declining the drive', async () => {
      mocks.cachedEntitlement = { entitled: false };
      mocks.getEntitlement.mockResolvedValue({ entitled: true });
      setSandboxDefaultSelection('agent-upgraded', root);

      await expect(resolvePendingSandboxSelection('agent-upgraded')).resolves.toEqual(root);
      expect(mocks.getEntitlement).toHaveBeenCalledTimes(1);

      consumePendingSandboxSelection('agent-upgraded');
      setSandboxDefaultSelection('agent-upgraded');
    });

    it('clears a persisted pre-cutover pick before both topic creation and dispatch', async () => {
      mocks.cachedEntitlement = { entitled: true };
      mocks.getEntitlement.mockResolvedValue({ entitled: true, migration: { readOnly: false } });
      seedPendingSandboxSelection('old-draft', { workingDirectory: 'old' });
      await resolvePendingSandboxSelection('old-draft');
      expect(toSandboxTopicMetadata(consumePendingSandboxSelection('old-draft'))).toMatchObject({
        sandboxTemporary: true,
        sandboxWorkingDirectory: undefined,
      });
    });

    it('keeps an explicit pick, including the temporary sandbox', async () => {
      mocks.cachedEntitlement = { entitled: true };
      setSandboxDefaultSelection('agent-picked', root);
      setPendingSandboxSelection('agent-picked', {});

      await expect(resolvePendingSandboxSelection('agent-picked')).resolves.toEqual({});

      consumePendingSandboxSelection('agent-picked');
      setSandboxDefaultSelection('agent-picked');
    });

    it('reads a failed lookup, or an agent without a default, as no drive', async () => {
      mocks.getEntitlement.mockRejectedValue(new Error('offline'));
      setSandboxDefaultSelection('agent-offline', root);

      await expect(resolvePendingSandboxSelection('agent-offline')).resolves.toBeUndefined();
      await expect(resolvePendingSandboxSelection('agent-none')).resolves.toBeUndefined();

      setSandboxDefaultSelection('agent-offline');
    });
  });

  // A plan without a drive learns so only from the entitlement; a first send
  // made before then still starts from the remembered repository.
  describe('temporary-sandbox default', () => {
    it('is carried by a first send once the plan turns out to have no drive', async () => {
      mocks.cachedEntitlement = undefined;
      mocks.getEntitlement.mockResolvedValueOnce({ entitled: false });
      setSandboxDefaultSelection('agent-nodrive', { workingDirectory: '.' });
      setSandboxTemporaryDefaultSelection('agent-nodrive', { environmentId: 'env_repo' });

      await expect(resolvePendingSandboxSelection('agent-nodrive')).resolves.toEqual({
        environmentId: 'env_repo',
      });

      consumePendingSandboxSelection('agent-nodrive');
      setSandboxDefaultSelection('agent-nodrive');
      setSandboxTemporaryDefaultSelection('agent-nodrive');
    });

    it('gives way to the drive default when the plan has a drive', async () => {
      mocks.cachedEntitlement = { entitled: true };
      mocks.getEntitlement.mockResolvedValue({ entitled: true });
      setSandboxDefaultSelection('agent-drive', { workingDirectory: 'notes' });
      setSandboxTemporaryDefaultSelection('agent-drive', { environmentId: 'env_repo' });

      await expect(resolvePendingSandboxSelection('agent-drive')).resolves.toEqual({
        workingDirectory: 'notes',
      });

      mocks.cachedEntitlement = undefined;
      consumePendingSandboxSelection('agent-drive');
      setSandboxDefaultSelection('agent-drive');
      setSandboxTemporaryDefaultSelection('agent-drive');
    });
  });
});
