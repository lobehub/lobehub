import type { WorkingDirConfig, WorkingDirEntry } from '@lobechat/types';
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
 * Call only after the dispatch authorization passed: the run is about to
 * execute in this directory, so listing it grants no wider read than the run
 * itself has. Existing entries are left as they are (no MRU reorder, cache
 * kept); a failed write never fails the run.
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

  const add = (dirs: WorkingDirEntry[]) => (listed(dirs) ? dirs : upsertWorkingDir(config, dirs));

  try {
    if (device.workspaceId) {
      // Members share a workspace device's list: add under the row lock so a
      // concurrent picker write is not overwritten by this run's snapshot.
      await deviceModel.mutateWorkspaceDeviceWorkingDirs(device.deviceId, add);
    } else {
      await deviceModel.update(device.deviceId, { workingDirs: add(device.workingDirs ?? []) });
    }
  } catch (error) {
    log('execAgent: registerDeviceRunWorkingDirectory failed (non-fatal): %O', error);
  }
};
