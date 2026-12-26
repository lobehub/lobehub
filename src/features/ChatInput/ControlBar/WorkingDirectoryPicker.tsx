'use client';

import { isDesktop } from '@lobechat/const';
import { getFixedAgentWorkingDirectory, hasFixedWorkingDirectoryPolicy } from '@lobechat/types';
import { Icon, Tooltip } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { LockIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import {
  resolveAgentWorkingDirectorySource,
  resolveTargetDeviceId,
} from '@/helpers/agentWorkingDirectory';
import {
  getWorkingDirectoryName,
  getWorkingDirectoryPathString,
} from '@/helpers/workingDirectoryPath';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { deviceSelectors, useDeviceStore } from '@/store/device';
import { useElectronStore } from '@/store/electron';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

import { useTopicId } from '../hooks/useTopicId';
import { useCommitWorkingDirectory } from './useCommitWorkingDirectory';
import { useMigrateDeviceRecents } from './useMigrateDeviceRecents';
import { workingDirectoryChipStyles } from './workingDirectoryChipStyles';
import { WorkingDirectoryMenu } from './WorkingDirectoryMenu';

/**
 * The author fixed the directory for members: every run lands in the agent's
 * own directory and the server ignores any pick, so offer none. A use-only
 * member does not receive the path itself, so the chip then names the lock.
 */
const FixedWorkingDirectoryChip = memo<{ path?: string }>(({ path }) => {
  const { t } = useTranslation('device');
  return (
    <Tooltip
      title={
        path
          ? `${t('workingDirectory.fixedTooltip')} · ${path}`
          : t('workingDirectory.fixedTooltip')
      }
    >
      <div aria-disabled {...stylex.props(workingDirectoryChipStyles.chip)}>
        <Icon icon={LockIcon} size={ICON_SIZE.xs} />
        <span {...stylex.props(workingDirectoryChipStyles.label)}>
          {path ? (getWorkingDirectoryName(path) ?? path) : t('workingDirectory.fixed')}
        </span>
      </div>
    </Tooltip>
  );
});
FixedWorkingDirectoryChip.displayName = 'FixedWorkingDirectoryChip';

interface WorkingDirectoryPickerProps {
  agentId: string;
  /** Label shown on the chip when no directory is selected. */
  emptyLabel?: string;
}

/**
 * Unified working-directory picker for both local and remote runs. Recents come
 * from the target device's `device.workingDirs`; picks write through the unified
 * `useCommitWorkingDirectory` (topic override / agent per-device choice). When
 * the target is this machine, the native folder dialog is offered; a true remote
 * device falls back to manual path entry (its filesystem isn't browsable here).
 *
 * The device-wide **default** directory (`device.defaultCwd`) is surfaced
 * explicitly — the row carrying it wears a "default" badge, and any row can be
 * promoted to the default from its hover actions — so the fallback the agent
 * runs in when nothing is picked is never invisible.
 */
const WorkingDirectoryPicker = memo<WorkingDirectoryPickerProps>(({ agentId, emptyLabel }) => {
  const topicId = useTopicId();
  // Populate the device store (SWR dedupes across callers). Devices sit behind an
  // authed lambda procedure, so only fetch once signed in (desktop always fetches).
  const isLogin = useUserStore(authSelectors.isLogin);
  useDeviceStore((s) => s.useFetchDevices)(isLogin || isDesktop);
  // One-time fold of legacy localStorage recents into device.workingDirs.
  useMigrateDeviceRecents();

  // Effective config (shared row + this member's device override)
  // so recents / default cwd / the selected-repo label all resolve against the
  // device THIS member's run actually targets.
  const { agencyConfig, workspaceScoped } = useEffectiveAgencyConfig(agentId, { topicId });
  const currentDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);
  const targetDeviceId = resolveTargetDeviceId(agencyConfig, currentDeviceId, {
    workspaceScoped,
  });
  // The local machine's filesystem is browsable; a remote device's is not.
  const isLocalDevice = isDesktop && !!targetDeviceId && targetDeviceId === currentDeviceId;

  const rawDeviceDefaultCwd = useDeviceStore(deviceSelectors.getDeviceDefaultCwd(targetDeviceId));
  const deviceDefaultCwd = getWorkingDirectoryPathString(rawDeviceDefaultCwd);
  const rawTopicWorkingDirectory = useChatStore(topicSelectors.getTopicWorkingDirectory(topicId));
  const topicWorkingDirectory = getWorkingDirectoryPathString(rawTopicWorkingDirectory);
  const topicWorkingDirectoryConfig = useChatStore((s) =>
    topicId ? topicSelectors.getTopicById(topicId)(s)?.metadata?.workingDirectoryConfig : undefined,
  );
  const rawLegacyAgentWorkingDirectory = useAgentStore(
    (s) => s.localAgentWorkingDirectoryMap[agentId],
  );
  const legacyAgentWorkingDirectory = getWorkingDirectoryPathString(rawLegacyAgentWorkingDirectory);

  // The explicitly-selected REPO (no home fallback) — drives the directory label,
  // the active check, and the Reset affordance. Resolves to the SOURCE path
  // (repo root), never the active worktree: the label shows the repo the agent is
  // bound to, while the worktree switcher in git status tracks the active
  // worktree separately.
  const resolvedSelectedDir = resolveAgentWorkingDirectorySource({
    agencyConfig,
    currentDeviceId,
    deviceDefaultCwd,
    legacyAgentWorkingDirectory,
    topicWorkingDirectory,
    topicWorkingDirectoryConfig,
    workspaceScoped,
  });
  const selectedDir = getWorkingDirectoryPathString(resolvedSelectedDir);

  // Reset only makes sense when an agent-level override exists. The device-wide
  // `deviceDefaultCwd` isn't clearable from here (it's the fallback itself), so
  // gating on it would render a dead button when the cwd comes from the default.
  const agentChoice = targetDeviceId
    ? agencyConfig?.workingDirByDevice?.[targetDeviceId]
    : undefined;
  const hasClearableSelection = !!(
    topicWorkingDirectory ||
    agentChoice ||
    legacyAgentWorkingDirectory
  );

  const { clear, commit } = useCommitWorkingDirectory(agentId, topicId);

  // Read from the policy summary, not the full check: a use-only member's
  // config has the device binding redacted, yet the server still holds them
  // to the author's directory.
  if (hasFixedWorkingDirectoryPolicy(agencyConfig))
    return <FixedWorkingDirectoryChip path={getFixedAgentWorkingDirectory(agencyConfig)} />;

  return (
    <WorkingDirectoryMenu
      deviceDefaultCwd={deviceDefaultCwd}
      emptyLabel={emptyLabel}
      isLocalDevice={isLocalDevice}
      selectedDir={selectedDir}
      targetDeviceId={targetDeviceId}
      onClear={hasClearableSelection ? clear : undefined}
      onPick={commit}
    />
  );
});

WorkingDirectoryPicker.displayName = 'WorkingDirectoryPicker';
export default WorkingDirectoryPicker;
