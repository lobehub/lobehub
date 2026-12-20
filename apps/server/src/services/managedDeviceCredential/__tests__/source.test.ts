// @vitest-environment node
import { deviceUnlockCredKey } from '@lobechat/const/deviceUnlock';
import { channelRunMetadata } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { credentialSource } from '../source';

const resolveVault = vi.hoisted(() => vi.fn());
vi.mock('@/business/server/credentialVault', () => ({ resolveCredentialVault: resolveVault }));

const input = {
  key: 'GITHUB_TOKEN',
  operationId: 'op-1',
  record: true,
  userId: 'requester',
  workspaceId: 'ws-1',
};
const authored = channelRunMetadata({ requesterAuthored: true });
const attached = { ...authored, attachedCredentials: ['GITHUB_TOKEN'] };

describe('credentialSource', () => {
  beforeEach(() => {
    resolveVault.mockReset();
    resolveVault.mockResolvedValue(undefined);
  });

  it("resolves from the requester's vault as before when the deployment has no opinion", async () => {
    expect(await credentialSource(attached, input)).toEqual({
      includePrivate: true,
      userId: 'requester',
    });
    expect(await credentialSource(authored, input)).toEqual({ userId: 'requester' });
    expect(
      await credentialSource(
        {
          ...channelRunMetadata({ requesterAuthored: false }),
          attachedCredentials: ['GITHUB_TOKEN'],
        },
        input,
      ),
    ).toEqual({ userId: 'requester' });
    expect(await credentialSource(null, input)).toEqual({ userId: 'requester' });
  });

  it("includes the creator's private credentials for a Task tick that carries the Task's allowance", async () => {
    const tick = {
      attachedCredentials: ['GITHUB_TOKEN'],
      taskRun: { taskId: 't', trigger: 'schedule' },
    };
    expect(await credentialSource({ ...tick, taskCredentialRun: true }, input)).toEqual({
      includePrivate: true,
      userId: 'requester',
    });
    // The keys alone, without the runner's flag, are not the creator's choice.
    expect(await credentialSource(tick, input)).toEqual({ userId: 'requester' });
    expect(
      await credentialSource(
        { taskCredentialRun: true, taskRun: { taskId: 't', trigger: 'schedule' } },
        input,
      ),
    ).toEqual({ userId: 'requester' });
  });

  it('asks the deployment with the run metadata and uses the vault it names', async () => {
    resolveVault.mockResolvedValue({ credentialId: 12, includePrivate: true, userId: 'other' });
    expect(await credentialSource(attached, input)).toEqual({
      credentialId: 12,
      includePrivate: true,
      userId: 'other',
    });
    expect(resolveVault).toHaveBeenCalledWith({ ...input, metadata: attached });
    await credentialSource(attached, { ...input, record: false });
    expect(resolveVault).toHaveBeenLastCalledWith(expect.objectContaining({ record: false }));
  });

  it('never resolves a Mac unlock password, whatever the deployment would answer', async () => {
    resolveVault.mockResolvedValue({ userId: 'requester' });
    expect(
      await credentialSource(attached, { ...input, key: deviceUnlockCredKey('mac-1') }),
    ).toBeNull();
    expect(resolveVault).not.toHaveBeenCalled();
  });

  it('resolves nothing, and never falls back to the requester, when the deployment refuses', async () => {
    resolveVault.mockResolvedValue(null);
    expect(await credentialSource(attached, input)).toBeNull();
  });
});
