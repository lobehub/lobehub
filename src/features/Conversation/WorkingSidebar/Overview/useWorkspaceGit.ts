import { toast } from '@lobehub/ui';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { gitService } from '@/services/git';
import {
  useFetchGitAheadBehind,
  useFetchGitBranch,
  useFetchGitWorktrees,
  useReviewPatches,
} from '@/store/device';

import {
  collectChangeStats,
  isLinkedWorktreeCheckout,
  shouldShowGitSkeleton,
} from './overviewData';

interface UseWorkspaceGitOptions {
  active: boolean;
  deviceId?: string;
  onRefreshPullRequest: () => Promise<unknown>;
  repoType?: string;
  workingDirectory?: string;
  /** A worktree the cleanup removed has no folder left to read git from. */
  worktreeRemoved: boolean;
}

/** The working directory's git state for the Overview, and the pull / push it offers. */
export const useWorkspaceGit = ({
  active,
  deviceId,
  onRefreshPullRequest,
  repoType,
  workingDirectory,
  worktreeRemoved,
}: UseWorkspaceGitOptions) => {
  const { t: tDevice } = useTranslation('device');
  const gitPath = active && repoType && !worktreeRemoved ? workingDirectory : undefined;
  const {
    data: branchData,
    error: branchError,
    isConfirmed: branchConfirmed,
    isLoading: branchLoading,
    mutate: mutateBranch,
  } = useFetchGitBranch(deviceId, gitPath);
  const {
    data: aheadBehind,
    error: aheadBehindError,
    isConfirmed: aheadBehindConfirmed,
    mutate: mutateAheadBehind,
  } = useFetchGitAheadBehind(deviceId, gitPath);
  const {
    data: reviewData,
    error: reviewError,
    isLoading: reviewLoading,
    mutate: mutateReview,
  } = useReviewPatches(gitPath, 'unstaged', undefined, deviceId, active);
  const {
    data: worktreesData,
    isConfirmed: worktreesConfirmed,
    isLoading: worktreesLoading,
    mutate: mutateWorktrees,
  } = useFetchGitWorktrees(deviceId, gitPath);
  const worktrees = worktreesData ?? [];
  const [pulling, setPulling] = useState(false);
  const [pushing, setPushing] = useState(false);

  const changeStats = useMemo(() => collectChangeStats(reviewData), [reviewData]);

  const refresh = useCallback(async () => {
    await Promise.all([
      mutateBranch(),
      mutateAheadBehind(),
      mutateReview(),
      mutateWorktrees(),
      onRefreshPullRequest(),
    ]);
  }, [mutateBranch, mutateAheadBehind, mutateReview, mutateWorktrees, onRefreshPullRequest]);

  // Flip the displayed branch instantly on checkout; the switcher's
  // onAfterCheckout reconciles once the checkout lands (same as GitStatus).
  const optimisticCheckout = useCallback(
    (nextBranch: string) => {
      void mutateBranch({ branch: nextBranch, detached: false }, { revalidate: false });
    },
    [mutateBranch],
  );

  const syncBusy = pulling || pushing;

  const sync = useCallback(
    async (direction: 'pull' | 'push') => {
      if (syncBusy || !workingDirectory) return;
      const setBusy = direction === 'pull' ? setPulling : setPushing;
      setBusy(true);
      try {
        const run = direction === 'pull' ? gitService.pullGitBranch : gitService.pushGitBranch;
        const result = await run({ deviceId, path: workingDirectory });
        const pull = direction === 'pull';
        if (result.success) {
          if (result.noop)
            toast.info(tDevice(pull ? 'workingDirectory.pullNoop' : 'workingDirectory.pushNoop'));
          else
            toast.success(
              tDevice(pull ? 'workingDirectory.pullSuccess' : 'workingDirectory.pushSuccess'),
            );
          await refresh();
        } else {
          toast.error(
            result.error ||
              tDevice(pull ? 'workingDirectory.pullFailed' : 'workingDirectory.pushFailed'),
          );
        }
      } finally {
        setBusy(false);
      }
    },
    [deviceId, refresh, syncBusy, tDevice, workingDirectory],
  );

  return {
    // The branch and its counts may be stale-first paints from the last
    // session. Checkout, pull and push assume both still describe the live
    // branch, so they stay inert until this session confirms both reads — a
    // faster branch probe must not enable sync against the previous branch's
    // ahead/behind snapshot.
    actionsBlocked: syncBusy || !branchConfirmed || !aheadBehindConfirmed,
    aheadBehind,
    branch: branchData?.branch,
    changeStats,
    // Stale-first: the small git reads are replicas (`@/store/device/gitStatus`),
    // so after a reload they paint from the persisted copy while the rest (e.g.
    // the diff patches) are still in flight. Rows whose own read is pending
    // render a placeholder instead.
    changesPending: reviewData === undefined && reviewLoading,
    detached: branchData?.detached,
    error: branchError || aheadBehindError || reviewError,
    isLinkedWorktree: isLinkedWorktreeCheckout(workingDirectory, worktrees),
    loading: shouldShowGitSkeleton({
      hasData:
        branchData !== undefined ||
        aheadBehind !== undefined ||
        reviewData !== undefined ||
        worktreesData !== undefined,
      loading: branchLoading || reviewLoading || worktreesLoading,
    }),
    mutateWorktrees,
    optimisticCheckout,
    // The branch picker routes through the worktree list, so both reads must be
    // confirmed before either picker may act on them.
    pickersReady: branchConfirmed && worktreesConfirmed,
    pull: () => sync('pull'),
    pulling,
    push: () => sync('push'),
    pushing,
    refresh,
    worktrees,
  };
};

export type WorkspaceGit = ReturnType<typeof useWorkspaceGit>;
