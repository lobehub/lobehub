import { TRPCError } from '@trpc/server';
import { describe, expect, it, vi } from 'vitest';

import type { DeviceModel } from '@/database/models/device';

import {
  assertWorkspaceDeviceEditable,
  assertWorkspaceDeviceVisible,
  assertWorkspaceRootApproved,
  registerDeviceSkillRoots,
} from '../deviceWorkspaceGuard';

const mockModel = (
  row: {
    defaultCwd?: string | null;
    workingDirs?: Array<{ path: string; git?: { activeWorktree?: string } }>;
  } | null,
) =>
  ({
    findByDeviceId: vi.fn().mockResolvedValue(row),
  }) as unknown as DeviceModel;

describe('assertWorkspaceRootApproved', () => {
  it('allows a root that exactly matches a bound workingDir', async () => {
    const model = mockModel({ workingDirs: [{ path: '/Users/me/proj' }] });
    await expect(
      assertWorkspaceRootApproved(model, 'dev-1', '/Users/me/proj'),
    ).resolves.toBeUndefined();
  });

  it('allows a root nested inside a bound workingDir', async () => {
    const model = mockModel({ workingDirs: [{ path: '/Users/me/proj' }] });
    await expect(
      assertWorkspaceRootApproved(model, 'dev-1', '/Users/me/proj/packages/app'),
    ).resolves.toBeUndefined();
  });

  it('allows a root matching defaultCwd when no workingDirs match', async () => {
    const model = mockModel({ defaultCwd: '/Users/me/default', workingDirs: [] });
    await expect(
      assertWorkspaceRootApproved(model, 'dev-1', '/Users/me/default'),
    ).resolves.toBeUndefined();
  });

  it('rejects a root that escapes the approved roots (filesystem root)', async () => {
    const model = mockModel({ workingDirs: [{ path: '/Users/me/proj' }] });
    await expect(assertWorkspaceRootApproved(model, 'dev-1', '/')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('rejects a sibling directory that shares a path prefix but is not contained', async () => {
    const model = mockModel({ workingDirs: [{ path: '/Users/me/proj' }] });
    await expect(
      assertWorkspaceRootApproved(model, 'dev-1', '/Users/me/proj-evil'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('allows a root that matches a worktree activeWorktree', async () => {
    const model = mockModel({
      workingDirs: [{ path: '/Users/me/proj', git: { activeWorktree: '/Users/me/proj-feat-x' } }],
    });
    await expect(
      assertWorkspaceRootApproved(model, 'dev-1', '/Users/me/proj-feat-x'),
    ).resolves.toBeUndefined();
  });

  it('rejects when the device has no approved roots at all', async () => {
    const model = mockModel({ workingDirs: [] });
    await expect(
      assertWorkspaceRootApproved(model, 'dev-1', '/Users/me/proj'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects when the device row is missing', async () => {
    const model = mockModel(null);
    await expect(
      assertWorkspaceRootApproved(model, 'dev-1', '/Users/me/proj'),
    ).rejects.toBeInstanceOf(TRPCError);
  });

  it('keeps parent-level skill roots of earlier projects while their project stays approved', async () => {
    registerDeviceSkillRoots('dev-skills', [
      { projectRoot: '/repo-a/pkg', root: '/repo-a/.agents/skills' },
    ]);
    registerDeviceSkillRoots('dev-skills', [
      { projectRoot: '/repo-b/pkg', root: '/repo-b/.agents/skills' },
    ]);
    const model = mockModel({ workingDirs: [{ path: '/repo-a/pkg' }, { path: '/repo-b/pkg' }] });

    await expect(
      assertWorkspaceRootApproved(model, 'dev-skills', '/repo-a/.agents/skills'),
    ).resolves.toBeUndefined();
    await expect(
      assertWorkspaceRootApproved(model, 'dev-skills', '/repo-b/.agents/skills'),
    ).resolves.toBeUndefined();
  });

  it('revokes a parent-level skill root once its project is no longer approved', async () => {
    registerDeviceSkillRoots('dev-revoke', [
      { projectRoot: '/repo-a/pkg', root: '/repo-a/.agents/skills' },
    ]);
    const model = mockModel({ workingDirs: [{ path: '/elsewhere' }] });

    await expect(
      assertWorkspaceRootApproved(model, 'dev-revoke', '/repo-a/.agents/skills'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects an empty workspace root with BAD_REQUEST before hitting the DB', async () => {
    const model = mockModel({ workingDirs: [{ path: '/Users/me/proj' }] });
    await expect(assertWorkspaceRootApproved(model, 'dev-1', '')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(model.findByDeviceId).not.toHaveBeenCalled();
  });
});

describe('assertWorkspaceDeviceVisible', () => {
  const mockWorkspaceModel = (row: object | undefined) =>
    ({
      findWorkspaceDeviceById: vi.fn().mockResolvedValue(row),
    }) as unknown as DeviceModel;

  /** @example A visible registered device remains addressable by workspace RPCs. */
  it('allows a device the caller can see', async () => {
    const model = mockWorkspaceModel({ deviceId: 'public-dev' });
    await expect(assertWorkspaceDeviceVisible(model, 'public-dev')).resolves.toBeUndefined();
  });

  /** @example A Gateway-only ghost is not authorized after its workspace row is removed. */
  it('rejects a transient device with no workspace registry row', async () => {
    const model = mockWorkspaceModel(undefined);
    await expect(assertWorkspaceDeviceVisible(model, 'transient-dev')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  /** @example Another member's private device is indistinguishable from an unknown device. */
  it("rejects another member's private device with NOT_FOUND", async () => {
    const model = mockWorkspaceModel(undefined);
    await expect(
      assertWorkspaceDeviceVisible(model, 'someone-elses-private'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('assertWorkspaceDeviceEditable', () => {
  it.each([
    ['owner', 'owner'],
    ['member', 'enroller'],
  ] as const)('lets the %s edit the registration', (role, userId) => {
    expect(() => assertWorkspaceDeviceEditable(role, userId, 'enroller')).not.toThrow();
  });

  it('rejects any other member', () => {
    expect(() => assertWorkspaceDeviceEditable('member', 'member', 'enroller')).toThrow(TRPCError);
  });

  it('lets an admin edit any public device, managed or not', () => {
    const managed = { identitySource: 'managed-cloud-device', visibility: 'public' } as const;
    const machine = { identitySource: 'machine-id', visibility: 'public' } as const;
    expect(() =>
      assertWorkspaceDeviceEditable('admin', 'admin', 'enroller', managed),
    ).not.toThrow();
    expect(() =>
      assertWorkspaceDeviceEditable('admin', 'admin', 'enroller', machine),
    ).not.toThrow();
    expect(() => assertWorkspaceDeviceEditable('admin', 'admin', 'enroller')).toThrow(TRPCError);
    expect(() =>
      assertWorkspaceDeviceEditable('admin', 'admin', 'enroller', {
        ...machine,
        visibility: 'private',
      }),
    ).toThrow(TRPCError);
    expect(() =>
      assertWorkspaceDeviceEditable('admin', 'admin', 'enroller', {
        ...managed,
        visibility: 'private',
      }),
    ).toThrow(TRPCError);
    expect(() => assertWorkspaceDeviceEditable('member', 'member', 'enroller', machine)).toThrow(
      TRPCError,
    );
  });
});
