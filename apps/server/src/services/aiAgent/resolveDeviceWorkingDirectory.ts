import path from 'node:path';

import type { WorkingDirConfig, WorkingDirConfigValue } from '@lobechat/types';
import { dropTopicWorktree, getWorkingDirEffectivePath, isCheckoutOfSource } from '@lobechat/types';

const toWorkingDirConfig = (
  value: WorkingDirConfigValue | null | undefined,
): WorkingDirConfig | undefined => {
  if (!value) return;
  return typeof value === 'string' ? { path: value } : value;
};

/**
 * A topic's pinned cwd is a bare path recorded on one machine, so it only
 * holds on that machine. `topicDeviceId` (`topic.metadata.boundDeviceId`) names
 * it when known; for older topics without one, a Windows drive/UNC path on a
 * non-Windows device is the tell-tale that the pin came from elsewhere.
 */
const topicPinFitsDevice = (
  pinnedPath: string | undefined,
  params: { deviceId?: string; devicePlatform?: string | null; topicDeviceId?: string },
): boolean => {
  if (params.deviceId && params.topicDeviceId && params.deviceId !== params.topicDeviceId)
    return false;
  if (
    pinnedPath &&
    params.devicePlatform &&
    params.devicePlatform !== 'win32' &&
    path.win32.isAbsolute(pinnedPath) &&
    !path.posix.isAbsolute(pinnedPath)
  )
    return false;
  return true;
};

/**
 * Resolve the working directory for a device-bound run.
 *
 * Single source of truth for cwd precedence, shared by every server site that
 * needs it (hetero dispatch, workspace-init scan, new-topic backfill) so they
 * cannot drift. Mirrors the client picker's write rules in
 * `useCommitWorkingDirectory`:
 *
 *   topic override > brand-new-topic initial metadata > agent's per-device
 *   choice > device default.
 *
 * - `topicWorkingDirectory` — an existing topic's pinned cwd
 *   (`topic.metadata.workingDirectory`); wins once a conversation exists, but
 *   only on the device it was pinned on (`topicDeviceId` / `devicePlatform`).
 *   Another device — a sub-agent, or the agent moved to a new machine — skips
 *   it and resolves its own directory from the sources below.
 * - `initialWorkingDirectory` — only populated for a brand-new topic
 *   (`appContext.initialTopicMetadata.workingDirectory`, e.g. the primary repo).
 * - `workingDirByDevice[deviceId]` — the agent's per-device pick from the picker
 *   when no topic existed yet.
 * - `deviceDefaultCwd` — the device's user-configured default.
 *
 * A source that holds a REPO IDENTIFIER is skipped rather than trusted: see
 * `isRepoIdentifier` below — the selection's unit has to match the run's target.
 */
export const resolveDeviceWorkingDirectoryConfig = (params: {
  deviceDefaultCwd?: string | null;
  deviceId?: string;
  devicePlatform?: string | null;
  /**
   * The agent's author fixed the directory for members
   * (`isWorkingDirectorySelectionFixed` on the run's EFFECTIVE config). The
   * member-chosen sources — the topic pin and a new topic's initial directory —
   * are then skipped, so the run lands in the agent's own directory whatever a
   * member picked for the conversation.
   */
  fixedToAgentDirectory?: boolean;
  initialWorkingDirectory?: string;
  initialWorkingDirectoryConfig?: WorkingDirConfig;
  /** Repos this run carries (`topic.metadata.repos`, seeded from a Task's own selection). */
  repos?: string[];
  topicDeviceId?: string;
  topicWorkingDirectory?: string;
  topicWorkingDirectoryConfig?: WorkingDirConfig;
  workingDirByDevice?: Record<string, WorkingDirConfigValue> | null;
}): WorkingDirConfig | undefined => {
  // `owner/repo` is a repo, not a directory on this machine: taking one as the
  // device cwd would override the machine's own choice with a path that does not
  // exist here, and the spawned CLI would start in it. A real machine path is
  // absolute, so it can never equal a repo entry; skipping these costs nothing
  // when the run is genuinely cloud-bound (the sandbox reads `repos`, not the cwd).
  const isRepoIdentifier = (path?: string): boolean =>
    !!path && (params.repos ?? []).includes(path);

  const savedChoice = toWorkingDirConfig(
    params.deviceId ? params.workingDirByDevice?.[params.deviceId] : undefined,
  );
  // Saved choices may still hold a worktree created for some earlier topic.
  const agentChoice = savedChoice && dropTopicWorktree(savedChoice);
  const topicPin =
    params.topicWorkingDirectoryConfig ??
    (params.topicWorkingDirectory ? { path: params.topicWorkingDirectory } : undefined);

  if (params.fixedToAgentDirectory) {
    // The author's own pick is trusted as-is. `repos` is topic metadata a
    // member can write, so it must not be able to discard the fixed directory
    // as a "repo identifier" and drop the run into the device default.
    const fixed =
      agentChoice ?? (params.deviceDefaultCwd ? { path: params.deviceDefaultCwd } : undefined);
    // A conversation's own worktree of the fixed repo still counts as that
    // repo: keep the pin (and its `git` state) when its source is the same
    // path AND every place a run may actually start from it — the session
    // path a CLI spawns in, the active worktree — is a checkout of that repo.
    // Comparing `path` alone would let a member-written `sessionPath` move
    // the run anywhere on the device.
    const sameSource = (config?: WorkingDirConfig) => {
      if (!fixed || config?.path !== fixed.path) return undefined;
      const alternates = [config.sessionPath, config.git?.activeWorktree].filter(
        (value): value is string => !!value,
      );
      return alternates.every((alternate) => isCheckoutOfSource(alternate, fixed.path))
        ? config
        : undefined;
    };
    return (
      (topicPinFitsDevice(topicPin?.path, params) ? sameSource(topicPin) : undefined) ??
      sameSource(params.initialWorkingDirectoryConfig) ??
      fixed
    );
  }

  if (topicPin && topicPinFitsDevice(topicPin.path, params) && !isRepoIdentifier(topicPin.path)) {
    return topicPin;
  }

  const initialConfig = params.initialWorkingDirectoryConfig;
  if (initialConfig && !isRepoIdentifier(initialConfig.path)) return initialConfig;
  if (params.initialWorkingDirectory && !isRepoIdentifier(params.initialWorkingDirectory)) {
    return { path: params.initialWorkingDirectory };
  }

  if (agentChoice) return agentChoice;
  if (params.deviceDefaultCwd) return { path: params.deviceDefaultCwd };
};

export const resolveDeviceWorkingDirectory = (
  params: Parameters<typeof resolveDeviceWorkingDirectoryConfig>[0],
): string | undefined => {
  const config = resolveDeviceWorkingDirectoryConfig(params);
  return getWorkingDirEffectivePath(config);
};
