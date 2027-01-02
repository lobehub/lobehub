import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ClipboardListIcon,
  GitBranchIcon,
  GitForkIcon,
} from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import RingLoadingIcon from '@/components/RingLoading';
import BranchSwitcher from '@/features/ChatInput/ControlBar/BranchSwitcher';
import WorktreeSwitcher from '@/features/ChatInput/ControlBar/WorktreeSwitcher';

import { SidebarRowSkeleton } from '../DeferredSkeleton';
import { OverviewRow, PickerGlyph, rowStyles } from './OverviewRow';
import type { WorkspaceGit } from './useWorkspaceGit';

const pathBasename = (path: string) => path.replaceAll('\\', '/').split('/').findLast(Boolean);

interface GitRowsProps {
  agentId?: string;
  deviceId?: string;
  git: WorkspaceGit;
  isGithub: boolean;
  sourcePath?: string;
  workingDirectory?: string;
}

/** Where the work happens in git: branch (with its picker), sync with upstream, worktree. */
export const GitRows = memo<GitRowsProps>(
  ({ agentId, deviceId, git, isGithub, sourcePath, workingDirectory }) => {
    const { t } = useTranslation('chat');
    const { t: tDevice } = useTranslation('device');
    const [switcherOpen, setSwitcherOpen] = useState(false);
    const { aheadBehind, branch, detached, pickersReady } = git;

    if (git.loading) return <SidebarRowSkeleton rows={2} />;
    if (git.error)
      return (
        <AsyncError
          align={'start'}
          error={git.error}
          title={t('workingPanel.overview.environmentError')}
          variant={'inline'}
          onRetry={() => void git.refresh()}
        />
      );

    const canSwitchBranch = !detached && !!agentId && !!workingDirectory && pickersReady;
    const showAhead = !!aheadBehind?.hasUpstream && aheadBehind.ahead > 0;
    const showBehind = !!aheadBehind?.hasUpstream && aheadBehind.behind > 0;

    const branchRow = (
      <OverviewRow
        icon={GitBranchIcon}
        interactive={canSwitchBranch}
        title={detached ? tDevice('workingDirectory.detachedHead', { sha: branch ?? '' }) : branch}
        trailing={canSwitchBranch ? <PickerGlyph /> : undefined}
        value={
          detached ? (
            <>
              <span {...stylex.props(rowStyles.num)}>{branch}</span>
              {t('workingPanel.overview.branch.detached')}
            </>
          ) : (
            branch
          )
        }
      />
    );

    return (
      <>
        {branch &&
          (canSwitchBranch ? (
            <BranchSwitcher
              agentId={agentId}
              currentBranch={branch}
              deviceId={deviceId}
              isGithub={isGithub}
              open={switcherOpen}
              path={workingDirectory}
              placement={'bottomLeft'}
              sourcePath={sourcePath ?? workingDirectory}
              worktrees={git.worktrees}
              onAfterCheckout={() => void git.refresh()}
              onExternalRefresh={git.refresh}
              onOpenChange={setSwitcherOpen}
              onOptimisticCheckout={git.optimisticCheckout}
            >
              {branchRow}
            </BranchSwitcher>
          ) : (
            branchRow
          ))}

        {showBehind && (
          <OverviewRow
            icon={ArrowDownIcon}
            iconColor={cssVar.colorError}
            value={t('workingPanel.overview.sync.behind', { count: aheadBehind!.behind })}
            trailing={
              git.pulling ? (
                <RingLoadingIcon size={'1em'} />
              ) : (
                <span {...stylex.props(rowStyles.rowAction)}>
                  {t('workingPanel.overview.sync.pull')}
                </span>
              )
            }
            onClick={git.actionsBlocked ? undefined : git.pull}
          />
        )}
        {showAhead && (
          <OverviewRow
            icon={ArrowUpIcon}
            iconColor={cssVar.colorInfo}
            value={t('workingPanel.overview.sync.ahead', { count: aheadBehind!.ahead })}
            trailing={
              git.pushing ? (
                <RingLoadingIcon size={'1em'} />
              ) : (
                <span {...stylex.props(rowStyles.rowAction)}>
                  {t('workingPanel.overview.sync.push')}
                </span>
              )
            }
            onClick={git.actionsBlocked ? undefined : git.push}
          />
        )}

        {git.isLinkedWorktree && branch && workingDirectory && agentId && (
          <WorktreeSwitcher
            agentId={agentId}
            currentBranch={branch}
            detached={detached}
            deviceId={deviceId}
            disabled={!pickersReady}
            isGithub={isGithub}
            path={workingDirectory}
            placement={'bottomLeft'}
            sourcePath={sourcePath ?? workingDirectory}
            worktrees={git.worktrees}
            onWorktreesChange={git.mutateWorktrees}
          >
            <OverviewRow
              icon={GitForkIcon}
              interactive={pickersReady}
              title={sourcePath ?? workingDirectory}
              trailing={pickersReady ? <PickerGlyph /> : undefined}
              value={t('workingPanel.overview.worktree.of', {
                name: pathBasename(sourcePath ?? workingDirectory),
              })}
            />
          </WorktreeSwitcher>
        )}
      </>
    );
  },
);

GitRows.displayName = 'OverviewGitRows';

/** Uncommitted changes in the working directory, opening the Review tab. */
export const ChangesRow = memo<{ git: WorkspaceGit; onOpen: () => void }>(({ git, onOpen }) => {
  const { t } = useTranslation('chat');
  if (git.loading || git.error) return null;
  const { changeStats } = git;

  return (
    <OverviewRow
      icon={ClipboardListIcon}
      trailing={
        git.changesPending ? (
          <RingLoadingIcon size={'1em'} />
        ) : changeStats.files > 0 ? (
          <>
            <span {...stylex.props(rowStyles.changeAdditions)}>+{changeStats.additions}</span>
            <span {...stylex.props(rowStyles.changeDeletions)}>−{changeStats.deletions}</span>
          </>
        ) : (
          t('workingPanel.overview.changes.none')
        )
      }
      value={
        changeStats.files > 0
          ? t('workingPanel.pr.reason.localDirty', { count: changeStats.files })
          : t('workingPanel.overview.changes')
      }
      onClick={onOpen}
    />
  );
});

ChangesRow.displayName = 'OverviewChangesRow';
