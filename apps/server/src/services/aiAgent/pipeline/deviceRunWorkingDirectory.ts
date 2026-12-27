import type { WorkingDirConfig, WorkingDirEntry } from '@lobechat/types';
import { dropTopicWorktree, isCentralWorktreePath } from '@lobechat/types';
import debug from 'debug';

import type { DeviceModel } from '@/database/models/device';
import { upsertWorkingDir } from '@/server/routers/lambda/deviceWorkingDirs';

const log = debug('lobe-server:ai-agent-service');

interface RunDevice {
  deviceId: string;
  workingDirs?: WorkingDirEntry[] | null;
  /** Set for a workspace-owned device row; personal rows have none. */
  workspaceId?: string | null;
}

/**
 * Record the directory a device run executes in on the device's `workingDirs`.
 *
 * `workingDirs` is the allowlist the device file routes check
 * (`assertWorkspaceRootApproved`): the Files panel and the edited-file preview
 * can only read inside a listed root. The picker records every directory it
 * picks, and a native run's workspace scan writes its cwd back, but a
 * heterogeneous (Claude Code / Codex) run reached its cwd from the agent's
 * per-device choice without either — so the files it edited there could not be
 * opened ("Unable to load this file") on a device whose list never held that
 * directory, such as a fresh managed cloud device.
 *
 * Call only once the run is authorized and about to be dispatched (not stopped
 * while it prepared): it is going to execute in this directory, so listing it
 * grants no wider read than the run itself has.
 *
 * The list is also what the picker offers for new topics, so a worktree the app
 * created for this topic is never stored on its source directory: it is listed
 * as an entry of its own, which keeps its files readable and which the picker
 * hides (`visibleRecentWorkingDirs`). Existing entries are left as
 * they are (no MRU reorder, cache kept); a failed write never fails the run.
 */
export const registerDeviceRunWorkingDirectory = async (
  deviceModel: DeviceModel,
  device: RunDevice | undefined,
  config: WorkingDirConfig | undefined,
): Promise<void> => {
  const path = config?.path.trim();
  if (!device || !config || !path) return;

  const listed = (dirs: readonly WorkingDirEntry[]) => dirs.some((dir) => dir.path === path);
  if (listed(device.workingDirs ?? [])) return;

  const source = dropTopicWorktree(config);
  const worktree =
    source === config ? undefined : (config.git?.activeWorktree ?? config.sessionPath);
  const add = (dirs: WorkingDirEntry[]) => {
    if (listed(dirs)) return dirs;
    const withWorktree =
      worktree && isCentralWorktreePath(worktree)
        ? upsertWorkingDir({ path: worktree, repoType: config.repoType }, dirs)
        : dirs;
    return upsertWorkingDir(source, withWorktree);
  };

  try {
    // Add under the row lock, against the stored list rather than this run's
    // snapshot, so a picker save or removal landing meanwhile is kept.
    await (device.workspaceId
      ? deviceModel.mutateWorkspaceDeviceWorkingDirs(device.deviceId, add)
      : deviceModel.mutatePersonalDeviceWorkingDirs(device.deviceId, add));
  } catch (error) {
    log('execAgent: registerDeviceRunWorkingDirectory failed (non-fatal): %O', error);
  }
};
