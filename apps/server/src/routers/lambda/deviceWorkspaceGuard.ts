import { isHiddenBrainDevice } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import type { WorkspaceRole } from '@/business/server/trpc-middlewares/workspaceAuth';
import type { DeviceModel } from '@/database/models/device';
import { isPathWithinRoot } from '@/server/services/deviceGateway';

/**
 * Refuse any user-initiated operation (terminal, tunnel, file browse, git,
 * CLI maintenance, `lh device exec`, or registration edit) against a hidden
 * coding-plan Brain node.
 */
export const HIDDEN_BRAIN_OPERABLE_REFUSAL =
  'This platform-managed Brain node does not allow direct terminal, file, or command access.';

/**
 * Registration edits are limited to the enrolling member and workspace owners.
 * A public workspace device is shared infrastructure, so a workspace admin may
 * manage it with the same rights as its enroller; pass `row` to let that rule
 * apply.
 */
export const canEditWorkspaceDevice = (
  role: WorkspaceRole | undefined,
  actorUserId: string,
  enrollerUserId: string,
  row?: { identitySource?: string | null; visibility?: 'private' | 'public' | null },
): boolean =>
  role === 'owner' ||
  enrollerUserId === actorUserId ||
  (role === 'admin' && row?.visibility === 'public');

/**
 * Using a workspace device (entering terminal, files, exec, or Agent runs) is
 * open to every non-viewer member once it is public. A private device can only
 * be entered by its assigned/enrolling user — workspace admins and workspace
 * owners keep visibility and stop/delete lifecycle controls, never implicit
 * execution access into another member's private machine.
 */
export const canOperateWorkspaceDevice = (
  role: WorkspaceRole | undefined,
  actorUserId: string,
  row: { identitySource?: string | null; userId: string; visibility: 'private' | 'public' },
): boolean => {
  if (row.visibility === 'private') {
    return row.userId === actorUserId;
  }
  return (
    (!!role && role !== 'viewer') || canEditWorkspaceDevice(role, actorUserId, row.userId, row)
  );
};

/** Throw unless the caller may edit this workspace device's registration. */
export const assertWorkspaceDeviceEditable = (
  role: WorkspaceRole | undefined,
  actorUserId: string,
  enrollerUserId: string,
  row?: Parameters<typeof canEditWorkspaceDevice>[3],
): void => {
  if (canEditWorkspaceDevice(role, actorUserId, enrollerUserId, row)) return;
  throw new TRPCError({
    code: 'FORBIDDEN',
    message:
      'Only the enrolling member, a workspace owner, or a workspace admin (public devices) can modify this device.',
  });
};

/**
 * In-memory cache of skill preview roots outside a project's working
 * directory, populated by `listProjectSkills` and consumed by
 * `assertWorkspaceRootApproved` to authorize read-only file previews without
 * persisting skill paths into the DB (which would leak into the UI's
 * working-directory list).
 *
 * Two kinds of grant: device skill directories (`~/.agents/skills`, …) hold
 * unconditionally; project skill directories found in a parent of the scanned
 * project carry that project and hold only while it is still approved, like
 * the memory grants below. Accumulates per device so scanning project B does
 * not revoke project A's grants, oldest evicted past the cap.
 */
const MAX_SKILL_ROOTS_PER_DEVICE = 50;

export interface DeviceSkillRootGrant {
  /** The project the skill directory was found above; absent for device skills. */
  projectRoot?: string;
  root: string;
}

const deviceSkillRoots = new Map<string, Map<string, DeviceSkillRootGrant>>();

export const registerDeviceSkillRoots = (deviceId: string, grants: DeviceSkillRootGrant[]) => {
  if (grants.length === 0) return;

  const current = deviceSkillRoots.get(deviceId) ?? new Map<string, DeviceSkillRootGrant>();
  for (const grant of grants) {
    if (!grant.root) continue;
    const key = JSON.stringify([grant.projectRoot ?? null, grant.root]);
    current.delete(key);
    current.set(key, grant);
  }
  while (current.size > MAX_SKILL_ROOTS_PER_DEVICE) current.delete(current.keys().next().value!);
  deviceSkillRoots.set(deviceId, current);
};

/**
 * Claude Code auto-memory directories (`~/.claude/projects/<key>/memory`),
 * registered by `listClaudeCodeMemory` once the caller proved the project
 * itself is an approved root, so the Memory tab can preview and save them.
 * Each grant keeps the project it was derived from and holds only while that
 * project is still approved: removing the project from the device's working
 * directories revokes its memory too. Accumulates per device (one per project
 * and memory directory), oldest evicted past the cap.
 */
const MAX_MEMORY_ROOTS_PER_DEVICE = 50;

interface DeviceMemoryRootGrant {
  memoryDir: string;
  /** The approved working directory the memory was listed for. */
  projectRoot: string;
}

const deviceMemoryRoots = new Map<string, Map<string, DeviceMemoryRootGrant>>();

export const registerDeviceMemoryRoot = (deviceId: string, grant: DeviceMemoryRootGrant) => {
  const { memoryDir, projectRoot } = grant;
  // A memory directory that covers its own project (a setting pointing
  // `autoMemoryDirectory` at `~` or `/`) would widen the project's grant to
  // the whole tree.
  if (!memoryDir || !projectRoot || isPathWithinRoot(memoryDir, projectRoot)) return;

  const grants = deviceMemoryRoots.get(deviceId) ?? new Map<string, DeviceMemoryRootGrant>();
  const key = JSON.stringify([projectRoot, memoryDir]);
  grants.delete(key);
  grants.set(key, { memoryDir, projectRoot });
  if (grants.size > MAX_MEMORY_ROOTS_PER_DEVICE) grants.delete(grants.keys().next().value!);
  deviceMemoryRoots.set(deviceId, grants);
};

const isWithinSkillRoots = (
  deviceId: string,
  workingDirectory: string,
  isProjectApproved: (projectRoot: string) => boolean,
): boolean =>
  [...(deviceSkillRoots.get(deviceId)?.values() ?? [])].some(
    ({ projectRoot, root }) =>
      isPathWithinRoot(root, workingDirectory) && (!projectRoot || isProjectApproved(projectRoot)),
  );

const isWithinMemoryGrant = (
  deviceId: string,
  workingDirectory: string,
  isProjectApproved: (projectRoot: string) => boolean,
): boolean =>
  [...(deviceMemoryRoots.get(deviceId)?.values() ?? [])].some(
    ({ memoryDir, projectRoot }) =>
      isPathWithinRoot(memoryDir, workingDirectory) && isProjectApproved(projectRoot),
  );

/**
 * Claude Code writes each background task's output to
 * `<tmp>/claude-<uid>/<project key>/<session id>/tasks/<task id>.output`, the
 * project key being the session's working directory with every
 * non-alphanumeric character replaced by `-`. The directory sits outside the
 * project, so a task's output is readable only through this derived grant: the
 * requested root must be exactly such a `tasks` directory whose project key
 * belongs to an approved root. Nothing is stored; the grant is re-derived from
 * the same server-owned roots on every read.
 */
const CLAUDE_CODE_TASK_OUTPUT_DIR =
  /^\/(?:[^/]+\/)*claude-\d+\/([^/]+)\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/tasks\/?$/i;

export const claudeCodeProjectKey = (cwd: string): string => cwd.replaceAll(/[^\da-z]/gi, '-');

/** macOS resolves `/tmp` and `/var` through `/private`; Claude Code keys the resolved path. */
const projectKeysOf = (root: string): string[] => {
  const trimmed = root.replace(/\/+$/, '');
  const aliases = [trimmed];
  if (/^\/(?:tmp|var)(?:\/|$)/.test(trimmed)) aliases.push(`/private${trimmed}`);
  if (/^\/private\/(?:tmp|var)(?:\/|$)/.test(trimmed))
    aliases.push(trimmed.slice('/private'.length));
  return aliases.map(claudeCodeProjectKey);
};

export const isClaudeCodeTaskOutputDir = (
  workingDirectory: string,
  approvedRoots: readonly string[],
): boolean => {
  if (workingDirectory.split('/').some((segment) => segment === '.' || segment === '..')) {
    return false;
  }
  const projectKey = CLAUDE_CODE_TASK_OUTPUT_DIR.exec(workingDirectory)?.[1];
  if (!projectKey) return false;
  return approvedRoots.some((root) => projectKeysOf(root).includes(projectKey));
};

const findWorkspaceDevice = (deviceModel: DeviceModel, deviceId: string, workspaceId?: string) =>
  workspaceId
    ? deviceModel.findWorkspaceDeviceById(deviceId)
    : deviceModel.findByDeviceId(deviceId);

/**
 * Validate that a client-supplied workspace root is actually one the user has
 * bound to this device.
 *
 * The file routes (move / rename / write / preview) receive `workingDirectory`
 * from the same untrusted browser session that supplies the file paths. The
 * gateway's `assertPathsWithinWorkspace` only proves the paths sit *inside that
 * directory* — it never proves the directory itself is legitimate. So a caller
 * could set `workingDirectory` to `/` (or `C:\`), pass that containment check
 * trivially, and reach any path on the device.
 *
 * To close that hole we re-derive the approved roots from the *server-owned*
 * device row — the `workingDirs` recent list and `defaultCwd`, both written only
 * via `device.updateDevice` / the run path, never trusted from this request —
 * and require the requested root to equal or nest inside one of them before any
 * RPC is forwarded. The picker upserts every chosen directory into `workingDirs`
 * (see `useCommitWorkingDirectory`) and run start upserts the bound cwd, so a
 * legitimately-selected workspace is always present here.
 *
 * Use the request's authorized workspace scope for shared devices: their
 * `userId` is the enroller, not necessarily the caller. Never fall back to a
 * personal row, whose approved directories belong to a different device scope.
 */
export const assertWorkspaceRootApproved = async (
  deviceModel: DeviceModel,
  deviceId: string,
  workingDirectory: string,
  workspaceId?: string,
): Promise<void> => {
  if (!workingDirectory) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'A workspace root is required for file operations',
    });
  }

  const device = await findWorkspaceDevice(deviceModel, deviceId, workspaceId);

  const approvedRoots = (device?.workingDirs ?? [])
    .flatMap((dir) => [dir.path, dir.git?.activeWorktree])
    .concat(device?.defaultCwd ? [device.defaultCwd] : [])
    .filter((root): root is string => Boolean(root));

  const isApprovedRoot = (target: string) =>
    approvedRoots.some((root) => isPathWithinRoot(root, target));
  const approved =
    isApprovedRoot(workingDirectory) ||
    isWithinSkillRoots(deviceId, workingDirectory, isApprovedRoot) ||
    isWithinMemoryGrant(deviceId, workingDirectory, isApprovedRoot) ||
    isClaudeCodeTaskOutputDir(workingDirectory, approvedRoots);

  if (!approved) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Working directory is not an approved workspace for this device',
    });
  }
};

/** A topic worktree inherits access only from a registered source directory. */
export const findRegisteredWorkspaceRoot = async (
  deviceModel: DeviceModel,
  deviceId: string,
  sourcePath: string,
  workspaceId?: string,
): Promise<string | undefined> => {
  const device = await findWorkspaceDevice(deviceModel, deviceId, workspaceId);
  const roots = [...(device?.workingDirs ?? []).map(({ path }) => path), device?.defaultCwd];
  return roots.reduce<string | undefined>((approved, root) => {
    if (!root || !isPathWithinRoot(root, sourcePath)) return approved;
    return !approved || isPathWithinRoot(root, approved) ? root : approved;
  }, undefined);
};

/**
 * Enforce the workspace device-visibility boundary for RPC routes.
 *
 * The gateway pool is addressed by workspace principal + deviceId and knows
 * nothing about visibility, so filtering the LIST paths is not enough — a
 * member holding another member's private deviceId (cached response,
 * pre-demotion state) could still drive tool/git/file RPCs against that
 * machine. Called once from `deviceProcedure` for every route that takes a
 * `deviceId` input: a workspace-scoped call against a device hidden from the
 * caller fails closed with the same NOT_FOUND an unknown device produces.
 *
 * The visible registry row is also the workspace execution authority. A live
 * Gateway connection without that row can be a stale process that missed an
 * Unshare RPC, so it must fail exactly like an unknown or private device.
 *
 * Use when:
 * - A workspace-scoped RPC accepts a client-supplied logical device ID
 *
 * Expects:
 * - `deviceModel` is already scoped to the authorized workspace and caller
 *
 * Returns:
 * - Nothing for a visible registered device; otherwise throws `NOT_FOUND`
 */
export const assertWorkspaceDeviceVisible = async (
  deviceModel: DeviceModel,
  deviceId: string,
): Promise<void> => {
  const device = await deviceModel.findWorkspaceDeviceById(deviceId);
  if (!device) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Workspace device not found.' });
  }
  if (isHiddenBrainDevice(device)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: HIDDEN_BRAIN_OPERABLE_REFUSAL });
  }
};
