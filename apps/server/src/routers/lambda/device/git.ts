import { WORKTREE_BRANCH_PREFIX } from '@lobechat/const';
import { deriveWorktreePath } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { z } from 'zod';

import { requireWorkspaceRoleWhenScoped } from '@/business/server/trpc-middlewares/workspaceAuth';
import { TopicModel } from '@/database/models/topic';
import { router } from '@/libs/trpc/lambda';
import { deviceGateway } from '@/server/services/deviceGateway';
import { parsePullRequestUrl } from '@/server/services/workRegistration/topicPullRequestLinks';
import { WorktreeCleanupService } from '@/server/services/worktreeCleanup';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { assertWorkspaceRootApproved } from '../deviceWorkspaceGuard';
import { assertDeviceOperable } from './guards';
import { deviceProcedure } from './procedures';

const log = debug('lobe-server:device-git');

/** A device's home directory rarely changes; reuse a recent system-info read. */
const WORKTREE_HOME_MAX_AGE_MS = 10 * 60 * 1000;

/** Changing a checkout on a shared device is operating it, not just reading it. */
const GIT_WRITE_ACTION = 'change repositories';

/**
 * A gateway read that resolved to `undefined` (gateway unconfigured, device
 * offline, RPC failed). Thrown rather than mapped to `[]` or `null`: `[]` is
 * indistinguishable from a real empty list, and released clients expect an
 * array, so only a procedure error keeps both old and new clients correct.
 */
const requireDeviceAnswer = <T>(result: T | undefined, what: string): T => {
  if (result === undefined)
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: `The device could not list ${what}.`,
    });
  return result;
};

export const gitRouter = router({
  /**
   * A device just connected to the gateway (desktop main process, `lh
   * connect`): run the worktree cleanups that waited for it while it was
   * offline. They run over the gateway after the response, so the device can
   * call this from its `connected` handler and move on.
   */
  drainWorktreeCleanups: deviceProcedure
    .input(z.object({ deviceId: z.string().min(1).max(64) }))
    .mutation(async ({ ctx, input }) => {
      const service = new WorktreeCleanupService(ctx.serverDB, ctx.userId, ctx.workspaceId);
      afterUnscoped(async () => {
        const summary = await service.runPendingForDevice(input.deviceId);
        if (Object.keys(summary.results).length > 0)
          log('drained worktree cleanups for %s: %o', input.deviceId, summary.results);
      });
      return { scheduled: true };
    }),

  /**
   * Granular git reads for a directory on a remote device, each via its own
   * device RPC so the web/remote git status bar mirrors the local desktop's
   * separate, differently-cadenced SWR hooks. Return `null` when offline / the
   * directory isn't a git repo.
   */
  gitBranch: deviceProcedure
    .input(z.object({ deviceId: z.string(), path: z.string() }))
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.gitBranch({
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),
  gitLinkedPullRequest: deviceProcedure
    .input(
      z.object({
        branch: z.string(),
        deviceId: z.string(),
        path: z.string(),
        pullRequestNumber: z.number().optional(),
        state: z.enum(['all', 'open']).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.gitLinkedPullRequest({
        branch: input.branch,
        deviceId: input.deviceId,
        path: input.path,
        pullRequestNumber: input.pullRequestNumber,
        state: input.state,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),
  gitPullRequestDetail: deviceProcedure
    .input(
      z.object({
        coreOnly: z.boolean().optional(),
        deviceId: z.string(),
        number: z.number().int().positive(),
        path: z.string(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.gitPullRequestDetail({
        coreOnly: input.coreOnly,
        deviceId: input.deviceId,
        number: input.number,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),
  gitPullRequestActivity: deviceProcedure
    .input(
      z.object({ deviceId: z.string(), number: z.number().int().positive(), path: z.string() }),
    )
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.gitPullRequestActivity({
        deviceId: input.deviceId,
        number: input.number,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),
  gitPullRequestMergeContext: deviceProcedure
    .input(
      z.object({
        baseRefName: z.string(),
        deviceId: z.string(),
        headRefOid: z.string().regex(/^[a-f\d]{40}$/i),
        number: z.number().int().positive(),
        path: z.string(),
        repo: z.object({ name: z.string(), owner: z.string() }),
      }),
    )
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.gitPullRequestMergeContext({
        ...input,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),
  gitWorkingTreeStatus: deviceProcedure
    .input(z.object({ deviceId: z.string(), path: z.string() }))
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.gitWorkingTreeStatus({
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),
  gitAheadBehind: deviceProcedure
    .input(
      z.object({
        /** Count this local branch instead of HEAD; the device echoes it back. */
        branch: z.string().optional(),
        deviceId: z.string(),
        path: z.string(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.gitAheadBehind({
        branch: input.branch,
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),
  /**
   * How many conversations are running in a directory on a device, so the
   * composer can confirm before a send switches that checkout's branch. Spans
   * every member's conversations in a workspace and returns only a count —
   * never which topics, or whose. Reads the database, not the device, so it
   * answers for an offline device too.
   */
  countRunningTopicsInDirectory: deviceProcedure
    .input(z.object({ deviceId: z.string(), path: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const topicModel = new TopicModel(ctx.serverDB, ctx.userId, ctx.workspaceId);
      return topicModel.countInFlightInDirectory({ deviceId: input.deviceId, path: input.path });
    }),
  /**
   * List the git worktrees attached to the same repository as a directory on a
   * remote device, via the device's `listGitWorktrees` RPC. Lets the web/remote
   * worktree picker mirror the local desktop's, populated over IPC.
   */
  listGitWorktrees: deviceProcedure
    .input(z.object({ deviceId: z.string(), path: z.string() }))
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.listGitWorktrees({
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? [];
    }),
  /**
   * List the local branches of a directory on a remote device, via the device's
   * `listGitBranches` RPC. Lets the web/remote branch switcher populate the same
   * dropdown the local desktop renders over IPC.
   */
  listGitBranches: deviceProcedure
    .input(
      z.object({
        deviceId: z.string(),
        path: z.string(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.listGitBranches({
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      // `[]` is a real answer (an unborn repo); a device that could not answer
      // is an error, never an empty list a client could cache over its copy.
      return requireDeviceAnswer(result, 'branches');
    }),
  /**
   * Checkout (or create) a branch in a directory on a remote device, via the
   * device's `checkoutGitBranch` RPC.
   */
  checkoutGitBranch: deviceProcedure
    .input(
      z.object({
        branch: z.string(),
        create: z.boolean().optional(),
        deviceId: z.string(),
        path: z.string(),
        /** With `create`, cut the new branch from this branch instead of HEAD. */
        startPoint: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, GIT_WRITE_ACTION);
      return deviceGateway.checkoutGitBranch({
        branch: input.branch,
        create: input.create,
        deviceId: input.deviceId,
        path: input.path,
        startPoint: input.startPoint,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  /**
   * Rename a branch in a directory on a remote device, via the device's
   * `renameGitBranch` RPC.
   */
  renameGitBranch: deviceProcedure
    .input(
      z.object({
        deviceId: z.string(),
        from: z.string(),
        path: z.string(),
        to: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, GIT_WRITE_ACTION);
      return deviceGateway.renameGitBranch({
        deviceId: input.deviceId,
        from: input.from,
        path: input.path,
        to: input.to,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  /**
   * Delete a branch in a directory on a remote device, via the device's
   * `deleteGitBranch` RPC.
   */
  deleteGitBranch: deviceProcedure
    .input(
      z.object({
        branch: z.string(),
        deviceId: z.string(),
        path: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, GIT_WRITE_ACTION);
      return deviceGateway.deleteGitBranch({
        branch: input.branch,
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  /**
   * Remove a worktree in a directory's repository on a remote device,
   * via the device's `removeGitWorktree` RPC.
   */
  removeGitWorktree: deviceProcedure
    .input(
      z.object({
        deviceId: z.string(),
        path: z.string(),
        worktreePath: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, GIT_WRITE_ACTION);
      return deviceGateway.removeGitWorktree({
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        worktreePath: input.worktreePath,
      });
    }),
  /**
   * Add a linked worktree on a fresh branch in a directory's repository on a
   * remote device, via the device's `addGitWorktree` RPC.
   *
   * The target directory is derived here from the trusted `sourcePath` (the
   * repo's main checkout, falling back to `path` for released clients) and
   * `branch` — `<home>/.lobehub/worktrees/<repoKey>/<branch>`, with `<home>`
   * from the device's reported `homePath` — rather than accepted from the
   * request, so a crafted web call can't ask the device to check out at an
   * arbitrary absolute path: the branch is folded to `-` in the folder name, so
   * it can't traverse. A device that does not report its home falls back to the
   * `<repo>-<branch>` sibling layout. The path is always absolute, so released
   * clients that run `git worktree add` verbatim keep working.
   */
  addGitWorktree: deviceProcedure
    .input(
      z.object({
        branch: z.string(),
        deviceId: z.string(),
        /** Creation receipt for an app-created worktree (`ownedWorktrees`). */
        ownerToken: z.string().max(128).optional(),
        path: z.string(),
        /** The repo's main checkout, which keys the folder; `path` may be a linked worktree. */
        sourcePath: z.string().optional(),
        /** Fork the worktree's branch from this branch instead of HEAD. */
        startPoint: z.string().optional(),
        /**
         * Name the folder after the branch without the app's own namespace
         * (`lobehub/x` → `…/x`). A flag rather than a prefix string: the server
         * owns which namespace is dropped, so the request can only choose
         * between two server-derived folders under the same root.
         */
        stripBranchPrefix: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, GIT_WRITE_ACTION);
      const systemInfo = await deviceGateway.queryDeviceSystemInfo(
        ctx.userId,
        input.deviceId,
        ctx.workspaceId,
        { maxAgeMs: WORKTREE_HOME_MAX_AGE_MS },
      );
      const homeDir = systemInfo?.homePath;
      if (!homeDir)
        log('addGitWorktree: no homePath for deviceId=%s, using sibling layout', input.deviceId);
      // `sourcePath` only names and hashes the central folder; the sibling
      // fallback places the checkout next to its key, so it keeps keying on
      // `path`, the repo git actually runs in, rather than on a client string.
      const keyPath = homeDir ? input.sourcePath || input.path : input.path;

      return deviceGateway.addGitWorktree({
        branch: input.branch,
        deviceId: input.deviceId,
        ownerToken: input.ownerToken,
        path: input.path,
        startPoint: input.startPoint,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
        worktreePath: deriveWorktreePath(keyPath, input.branch, {
          homeDir,
          stripBranchPrefix: input.stripBranchPrefix ? WORKTREE_BRANCH_PREFIX : undefined,
        }),
      });
    }),
  /**
   * Pull (`--ff-only`) the current branch of a directory on a remote device, via
   * the device's `pullGitBranch` RPC.
   */
  pullGitBranch: deviceProcedure
    .input(
      z.object({
        /** Sync this local branch instead of HEAD; the device echoes it back. */
        branch: z.string().optional(),
        deviceId: z.string(),
        path: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, GIT_WRITE_ACTION);
      return deviceGateway.pullGitBranch({
        branch: input.branch,
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  /**
   * Push the current branch of a directory on a remote device, via the device's
   * `pushGitBranch` RPC.
   */
  pushGitBranch: deviceProcedure
    .input(
      z.object({
        /** Sync this local branch instead of HEAD; the device echoes it back. */
        branch: z.string().optional(),
        deviceId: z.string(),
        path: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, GIT_WRITE_ACTION);
      return deviceGateway.pushGitBranch({
        branch: input.branch,
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  /**
   * Run a `gh pr` mutation (merge, auto-merge, ready, comment, close, ...) on a
   * directory on a remote device, via the device's `runPullRequestAction` RPC.
   */
  runGitPullRequestAction: deviceProcedure
    .use(requireWorkspaceRoleWhenScoped('member'))
    .input(
      z.object({
        action: z.discriminatedUnion('type', [
          z.object({
            admin: z.boolean().optional(),
            deleteBranch: z.boolean().optional(),
            headRefOid: z.string().regex(/^[a-f\d]{40}$/i),
            method: z.enum(['squash', 'merge', 'rebase']),
            type: z.literal('merge'),
          }),
          z.object({
            headRefOid: z.string().regex(/^[a-f\d]{40}$/i),
            method: z.enum(['squash', 'merge', 'rebase']),
            type: z.literal('autoMerge'),
          }),
          z.object({ type: z.literal('disableAutoMerge') }),
          z.object({ method: z.enum(['merge', 'rebase']), type: z.literal('updateBranch') }),
          z.object({ type: z.literal('ready') }),
          z.object({ body: z.string(), type: z.literal('comment') }),
          z.object({ type: z.literal('close') }),
          z.object({ type: z.literal('reopen') }),
          z.object({ head: z.string(), type: z.literal('deleteBranch') }),
          z.object({ base: z.string(), type: z.literal('changeBase') }),
        ]),
        deviceId: z.string(),
        number: z.number().int().positive(),
        path: z.string(),
        repository: z.object({ path: z.string().min(1), url: z.string().max(2048) }).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { action, deviceId, number, repository } = input;
      // Deleting the local branch must still run in the selected checkout.
      const target = action.type === 'merge' && action.deleteBranch ? undefined : repository;
      const pullRequest = target && parsePullRequestUrl(target.url);
      if (target && (!pullRequest || pullRequest.number !== number)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Expected the matching GitHub PR URL',
        });
      }

      const path = target?.path ?? input.path;
      await assertDeviceOperable(ctx, deviceId, GIT_WRITE_ACTION);
      await assertWorkspaceRootApproved(ctx.deviceModel, deviceId, path, ctx.workspaceId);
      return deviceGateway.runGitPullRequestAction({
        action,
        deviceId,
        number,
        path,
        ...(pullRequest && { url: pullRequest.url }),
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  /**
   * Working-tree (unstaged) per-file patches for a directory on a remote device,
   * via the device's `getGitWorkingTreePatches` RPC. Powers the web/remote Review
   * panel's unstaged diff. Returns `null` when offline / not a git repo.
   */
  getGitWorkingTreePatches: deviceProcedure
    .input(z.object({ deviceId: z.string(), path: z.string() }))
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.getGitWorkingTreePatches({
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),
  /**
   * Branch diff (current branch vs base ref) per-file patches for a directory on
   * a remote device, via the device's `getGitBranchDiff` RPC.
   */
  getGitBranchDiff: deviceProcedure
    .input(z.object({ baseRef: z.string().optional(), deviceId: z.string(), path: z.string() }))
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.getGitBranchDiff({
        baseRef: input.baseRef,
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),
  /**
   * List the remote branches of a directory on a remote device, via the device's
   * `listGitRemoteBranches` RPC. Populates the Review base-ref picker.
   */
  listGitRemoteBranches: deviceProcedure
    .input(z.object({ deviceId: z.string(), path: z.string() }))
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.listGitRemoteBranches({
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      // `[]` is a real answer (no `origin`); a device that could not answer is an error.
      return requireDeviceAnswer(result, 'remote branches');
    }),
  /**
   * Repo-relative paths of dirty working-tree files for a directory on a remote
   * device, via the device's `getGitWorkingTreeFiles` RPC. Powers the Files tab's
   * git-status overlay. Returns `null` when offline / not a git repo.
   */
  getGitWorkingTreeFiles: deviceProcedure
    .input(z.object({ deviceId: z.string(), path: z.string() }))
    .query(async ({ ctx, input }) => {
      const result = await deviceGateway.getGitWorkingTreeFiles({
        deviceId: input.deviceId,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),
  /**
   * Revert a single file in a directory on a remote device, via the device's
   * `revertGitFile` RPC.
   */
  revertGitFile: deviceProcedure
    .input(z.object({ deviceId: z.string(), filePath: z.string(), path: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, GIT_WRITE_ACTION);
      return deviceGateway.revertGitFile({
        deviceId: input.deviceId,
        filePath: input.filePath,
        path: input.path,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
});
