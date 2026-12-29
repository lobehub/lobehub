import { lstat, realpath } from 'node:fs/promises';

import type { HeterogeneousAgentCliJobAction } from '@lobechat/heterogeneous-agents';
import { getAgentCliJob, startAgentCliJob } from '@lobechat/heterogeneous-agents/agentCliJob';
import type { PrewarmHeteroAgentParams } from '@lobechat/heterogeneous-agents/protocol';
import type { AntigravityQuotaParams } from '@lobechat/heterogeneous-agents/quota';
import {
  copyLocalFiles,
  createLocalDirectory,
  createLocalFile,
  moveLocalFiles,
  renameLocalFile,
  writeLocalFile,
} from '@lobechat/local-file-shell/file';
import {
  addGitWorktree,
  assertLinkedWorktree,
  checkoutGitBranch,
  cleanupOwnedWorktree,
  deleteGitBranch,
  getGitAheadBehind,
  getGitBranch,
  getGitBranchDiff,
  getGitWorkingTreeFiles,
  getGitWorkingTreePatches,
  getGitWorkingTreeStatus,
  getLinkedPullRequest,
  getPullRequestActivity,
  getPullRequestDetail,
  getPullRequestMergeContext,
  type GitPullRequestAction,
  listGitBranches,
  listGitRemoteBranches,
  listGitWorktrees,
  pullGitBranch,
  pushGitBranch,
  removeGitWorktree,
  renameGitBranch,
  restoreOwnedWorktree,
  revertGitFile,
  runPullRequestAction,
} from '@lobechat/local-file-shell/git';
import type {
  CopyFilesParams,
  CreateDirectoryParams,
  CreateFileParams,
} from '@lobechat/local-file-shell/types';
import {
  AGENT_CREDENTIAL_UNSUPPORTED_MESSAGE,
  type DeviceCliRestartParams,
  type DeviceFileExportParams,
  type VisitorDirectoriesParams,
  type VisitorFencedRpcParams,
} from '@lobechat/types';
import { isPlainRecord } from '@lobechat/utils/object';

import {
  assertOutsideAgentCredentialRoot,
  fileRpcGuardedPaths,
} from './agentCredentials/pathGuard';
import { toRedactedAgentCredentialError } from './agentCredentials/redact';
import { defaultAgentCredentialRootDir } from './agentCredentials/store';
import { getAntigravityQuota } from './antigravityQuota';
import { listClaudeCodeMemory } from './claudeCodeMemory';
import { getClaudeCodeQuota, type GetClaudeCodeQuotaParams } from './claudeCodeQuota';
import { getCodexQuota, type GetCodexQuotaParams } from './codexQuota';
import {
  defaultCopyAssetForPublish,
  defaultGetLocalFilePreview,
  defaultReadExternalAssetForPublish,
  readFileForExport,
} from './filePreview';
import { getKimiCodeQuota, type GetKimiCodeQuotaParams } from './kimiCodeQuota';
import { listListeningPorts, type ListListeningPortsParams } from './listeningPorts';
import { defaultListProjectDirectory } from './projectFileIndex';
import { prepareSkillDirectory } from './skillDirectory';
import type {
  BrowseDirectoryParams,
  CloseTerminalParams,
  CopyAssetForPublishParams,
  CreateTerminalSessionParams,
  DeviceControlDeps,
  EnrollWorkspaceParams,
  ExternalAssetForPublishParams,
  InitWorkspaceParams,
  ListClaudeCodeMemoryParams,
  ListHeterogeneousAgentModelsParams,
  ListMcpToolsParams,
  ListProjectSkillsParams,
  LocalFilePreviewUrlParams,
  PrepareSkillDirectoryParams,
  ProjectDirectoryListParams,
  ProjectFileIndexParams,
  ProjectFileSearchParams,
  ReadMcpUiResourceParams,
  ReadTerminalParams,
  ResizeTerminalParams,
  TrashLocalFilesParams,
  UnenrollWorkspaceParams,
  WriteTerminalParams,
} from './types';
import { browseDirectory, initWorkspace, listProjectSkills, statPath } from './workspace';
import { assertEntriesWithinWorkspace, WORKSPACE_ESCAPE_MESSAGE } from './workspaceGuard';

/**
 * Every method name the device-control RPC dispatcher understands. Mirrors the
 * gateway's server-internal RPC surface — the gateway routes any `rpc_request`
 * by `method` here, so adding a device capability means one entry below plus its
 * handler, with no per-method gateway route.
 */
export const DEVICE_RPC_METHODS = [
  'enrollWorkspace',
  'unenrollWorkspace',
  'initWorkspace',
  'listHeterogeneousAgentModels',
  'prewarmHeteroAgent',
  'listMcpTools',
  'readMcpUiResource',
  'getAntigravityQuota',
  // Remote agent CLI install or update: start in the background, then poll the job.
  'startHeterogeneousAgentCliJob',
  'getHeterogeneousAgentCliJob',
  'getClaudeCodeQuota',
  'getCodexQuota',
  'getKimiCodeQuota',
  'listProjectSkills',
  'listClaudeCodeMemory',
  'prepareSkillDirectory',
  'browseDirectory',
  'statPath',
  'getProjectFileIndex',
  'listProjectDirectory',
  'searchProjectFiles',
  'getLocalFilePreview',
  'readFileForExport',
  'runWorktreeFileOperation',
  'readExternalAssetForPublish',
  'copyAssetForPublish',
  'moveLocalFiles',
  'renameLocalFile',
  'writeLocalFile',
  'createLocalFile',
  'createLocalDirectory',
  'copyLocalFiles',
  'trashLocalFiles',
  'getGitBranch',
  'getLinkedPullRequest',
  'getPullRequestDetail',
  'getPullRequestActivity',
  'getPullRequestMergeContext',
  'runPullRequestAction',
  'runPullRequestActionByUrl',
  'getGitWorkingTreeStatus',
  'getGitWorkingTreeFiles',
  'getGitWorkingTreePatches',
  'getGitBranchDiff',
  'getGitAheadBehind',
  'listGitBranches',
  'listGitRemoteBranches',
  'listGitWorktrees',
  'checkoutGitBranch',
  'renameGitBranch',
  'deleteGitBranch',
  'removeGitWorktree',
  'addGitWorktree',
  'cleanupOwnedWorktree',
  'restoreOwnedWorktree',
  'pullGitBranch',
  'pushGitBranch',
  'revertGitFile',
  'listListeningPorts',
  'getAppUpdateState',
  'checkAppUpdate',
  'installAppUpdate',
  'restartApp',
  // Interactive terminal (PTY). One session, drained by cursor — see
  // `CreateTerminalSessionParams` for why this is polling and not a stream.
  'createTerminalSession',
  'writeTerminal',
  'readTerminal',
  'resizeTerminal',
  'closeTerminal',
  'getCliUpdateState',
  'checkCliUpdate',
  'restartCli',
  // Provider credentials for heterogeneous agents. Server-internal only: the
  // params carry a secret, so they never come from an LLM-facing tool call.
  'installAgentCredential',
  'removeAgentCredential',
  'checkAgentCredential',
  'runManagedCredentialCommand',
  // Share visitors on a cloud machine: a visitor's own RPCs behind the fence, and the owner's
  // view of what each visitor stores.
  'runVisitorFencedRpc',
  'listVisitorDirectories',
  'removeVisitorDirectory',
  'endVisitorSessions',
  // Human-presence keep-alive for managed cloud machines: the daemon's
  // `rpc_request` activity hook renews the idle window for every RPC, so this
  // one only needs to arrive.
  'touchActivity',
  // One-time device secrets (ASC/1): signed requests out, sealed envelopes in, handles back.
  'createDeviceSecretRequest',
  'deliverDeviceSecret',
  'typeDeviceSecret',
  'cancelDeviceSecretRequest',
  'pairDeviceSecretClient',
] as const;

export type DeviceRpcMethod = (typeof DEVICE_RPC_METHODS)[number];

export { deviceRpcClients } from './rpcClients';

/** Why a client without the app-update handlers rejects those RPCs. */
export const APP_UPDATE_UNSUPPORTED_MESSAGE = 'This device client does not support remote updates';

const VISITOR_FENCE_UNSUPPORTED_MESSAGE =
  'This device client cannot isolate share visitors. Update the LobeHub CLI and retry.';

export const CLI_UPDATE_UNSUPPORTED_MESSAGE =
  'This device client does not support remote CLI updates';

export { AGENT_CREDENTIAL_UNSUPPORTED_MESSAGE };

/** Why a client without the device secret broker (the CLI daemon) rejects those RPCs. */
export const DEVICE_SECRET_UNSUPPORTED_MESSAGE =
  'This device client does not support one-time secrets';

/**
 * Run an agent-credential handler so its failure can never carry the secret
 * back over the gateway or into a device / server log.
 */
const runAgentCredentialRpc = async <T>(
  handler: ((params: unknown) => Promise<T>) | undefined,
  params: unknown,
): Promise<T> => {
  if (!handler) throw new Error(AGENT_CREDENTIAL_UNSUPPORTED_MESSAGE);
  try {
    return await handler(params);
  } catch (error) {
    throw toRedactedAgentCredentialError(error, params);
  }
};

/** Why a client that runs no MCP servers rejects `listMcpTools` and `readMcpUiResource`. */
export const MCP_UNSUPPORTED_MESSAGE = 'This device client does not support MCP servers';

/** Why a client without a recoverable trash (the CLI daemon) rejects `trashLocalFiles`. */
export const TRASH_UNSUPPORTED_MESSAGE = 'This device does not support moving files to the trash';

/**
 * Why a client without PTY handlers rejects the terminal RPCs. Hosts opt in by
 * providing the `*Terminal*` deps; the desktop app serves its own terminal over
 * IPC instead, so until it opts in a terminal opened against it is refused here
 * rather than left waiting for a session.
 */
export const TERMINAL_UNSUPPORTED_MESSAGE = 'This device client does not support a terminal';

/** File-mutation params carry the approved workspace root they must stay inside. */
type WorkspaceScoped<T> = T & { workspaceRoot?: string };

/**
 * The file-tree mutations (create / mkdir / copy / trash) always arrive with
 * the workspace root, so a request without one is refused rather than run
 * unchecked.
 */
const guardMutation = async (workspaceRoot: string | undefined, targets: string[]) => {
  if (!workspaceRoot) throw new Error(`${WORKSPACE_ESCAPE_MESSAGE}: missing workspace root`);
  await assertEntriesWithinWorkspace(workspaceRoot, targets);
};

/**
 * move / rename / write predate the root being sent; a server that still omits
 * it keeps working, and every server that sends it gets the device-side check.
 */
const guardLegacyMutation = async (workspaceRoot: string | undefined, targets: string[]) => {
  if (workspaceRoot) await assertEntriesWithinWorkspace(workspaceRoot, targets);
};

const worktreeFileMethods = new Set([
  'copyLocalFiles',
  'createLocalDirectory',
  'createLocalFile',
  'getLocalFilePreview',
  'moveLocalFiles',
  'renameLocalFile',
  'trashLocalFiles',
  'writeLocalFile',
]);

/**
 * Dispatch a generic server-internal device RPC by method name. This is the
 * single device-control entry point shared by the desktop main process
 * (`GatewayConnectionCtr`) and the CLI daemon (`lh connect`); both hand it the
 * raw `(method, params)` off the gateway WebSocket and inject their own
 * platform-specific `deps`.
 *
 * Git and workspace-scan methods run identical shared logic on every host; only
 * `getProjectFileIndex` / `getLocalFilePreview` (and the workspace-scan preview
 * approval) vary per host and come from `deps`.
 */
export const executeDeviceRpc = async (
  method: string,
  params: unknown,
  deps: DeviceControlDeps,
): Promise<unknown> => {
  // No file RPC may read, list or write inside the agent-credential store,
  // whatever `..` or symlink the path takes to get there.
  const guardedPaths = fileRpcGuardedPaths(method, params);
  if (guardedPaths.length > 0) {
    await assertOutsideAgentCredentialRoot(
      guardedPaths,
      deps.agentCredentialRootDir ?? defaultAgentCredentialRootDir(),
    );
  }

  switch (method) {
    // Remote workspace share: the host owns the gateway connections, so both
    // handlers are host-injected. A host that can't manage a second connection
    // rejects with a stable reason the server surfaces to the user.
    case 'enrollWorkspace': {
      if (!deps.enrollWorkspace)
        throw new Error('This device client does not support workspace sharing');
      return deps.enrollWorkspace(params as EnrollWorkspaceParams);
    }

    case 'unenrollWorkspace': {
      if (!deps.unenrollWorkspace)
        throw new Error('This device client does not support workspace sharing');
      return deps.unenrollWorkspace(params as UnenrollWorkspaceParams);
    }

    case 'initWorkspace': {
      return initWorkspace(params as InitWorkspaceParams, deps);
    }

    case 'listHeterogeneousAgentModels': {
      if (!deps.listHeterogeneousAgentModels) {
        throw new Error('This device client does not support heterogeneous agent model discovery');
      }
      return deps.listHeterogeneousAgentModels(params as ListHeterogeneousAgentModelsParams);
    }

    case 'prewarmHeteroAgent': {
      if (!deps.prewarmHeteroAgent) {
        throw new Error('This device client does not support heterogeneous agent prewarming');
      }
      return deps.prewarmHeteroAgent(params as PrewarmHeteroAgentParams);
    }

    case 'listMcpTools': {
      if (!deps.listMcpTools) throw new Error(MCP_UNSUPPORTED_MESSAGE);
      return deps.listMcpTools(params as ListMcpToolsParams);
    }

    case 'readMcpUiResource': {
      if (!deps.readMcpUiResource) throw new Error(MCP_UNSUPPORTED_MESSAGE);
      return deps.readMcpUiResource(params as ReadMcpUiResourceParams);
    }

    // Both hosts run the shared jobs; the scan's `installable` and `updatable`
    // flags are what tell the server a client knows these methods.
    case 'startHeterogeneousAgentCliJob': {
      const { action, type } = params as { action: HeterogeneousAgentCliJobAction; type: string };
      return startAgentCliJob(type, action);
    }

    case 'getHeterogeneousAgentCliJob': {
      return getAgentCliJob((params as { type: string }).type);
    }

    case 'getClaudeCodeQuota': {
      return getClaudeCodeQuota(params as GetClaudeCodeQuotaParams);
    }

    case 'getAntigravityQuota': {
      return getAntigravityQuota(params as AntigravityQuotaParams);
    }

    case 'getCodexQuota': {
      return getCodexQuota(params as GetCodexQuotaParams);
    }

    case 'getKimiCodeQuota': {
      return getKimiCodeQuota(params as GetKimiCodeQuotaParams);
    }

    case 'listProjectSkills': {
      return listProjectSkills(params as ListProjectSkillsParams, deps);
    }

    case 'listClaudeCodeMemory': {
      return listClaudeCodeMemory(params as ListClaudeCodeMemoryParams, deps);
    }

    case 'prepareSkillDirectory': {
      return prepareSkillDirectory(params as PrepareSkillDirectoryParams, deps);
    }

    case 'listListeningPorts': {
      return listListeningPorts(params as ListListeningPortsParams);
    }

    case 'browseDirectory': {
      return browseDirectory(params as BrowseDirectoryParams);
    }

    case 'statPath': {
      return statPath(params as { path: string });
    }

    case 'getProjectFileIndex': {
      return deps.getProjectFileIndex(params as ProjectFileIndexParams);
    }

    case 'listProjectDirectory': {
      return defaultListProjectDirectory(params as ProjectDirectoryListParams);
    }

    case 'searchProjectFiles': {
      return deps.searchProjectFiles(params as ProjectFileSearchParams);
    }

    case 'getLocalFilePreview': {
      return deps.getLocalFilePreview(params as LocalFilePreviewUrlParams);
    }

    case 'readFileForExport': {
      return readFileForExport(params as DeviceFileExportParams, deps.isExportRootApproved);
    }

    case 'runWorktreeFileOperation': {
      const { approvedRoot, rpc, sourcePath, worktreePath } = params as {
        approvedRoot: string;
        rpc: {
          method: string;
          params: { path?: string; workingDirectory?: string; workspaceRoot?: string };
        };
        sourcePath: string;
        worktreePath: string;
      };
      const isPreview = rpc.method === 'getLocalFilePreview';
      const root = isPreview ? rpc.params.workingDirectory : rpc.params.workspaceRoot;
      if (!worktreePath || !worktreeFileMethods.has(rpc.method) || root !== worktreePath)
        throw new Error('Invalid worktree file operation');
      const [realApprovedRoot, realSourcePath] = await Promise.all([
        realpath(approvedRoot),
        realpath(sourcePath),
      ]);
      if (realSourcePath !== realApprovedRoot) {
        await guardMutation(realApprovedRoot, [realSourcePath]);
      }
      await assertLinkedWorktree(realSourcePath, worktreePath, realApprovedRoot);

      // The Git check authorizes this request only. Use the contained reader
      // without adding the worktree to the desktop preview approval cache.
      if (isPreview) return defaultGetLocalFilePreview(rpc.params as LocalFilePreviewUrlParams);
      if (rpc.method === 'writeLocalFile' && rpc.params.path) {
        // Writes follow the final symlink. Other file mutations act on the entry itself.
        const file = rpc.params.path;
        const entry = await lstat(file).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
          return undefined;
        });
        if (entry?.isSymbolicLink()) await guardMutation(worktreePath, [await realpath(file)]);
      }
      return executeDeviceRpc(rpc.method, rpc.params, deps);
    }

    case 'readExternalAssetForPublish': {
      return (deps.readExternalAssetForPublish ?? defaultReadExternalAssetForPublish)(
        params as ExternalAssetForPublishParams,
      );
    }

    case 'copyAssetForPublish': {
      return (deps.copyAssetForPublish ?? defaultCopyAssetForPublish)(
        params as CopyAssetForPublishParams,
      );
    }

    case 'moveLocalFiles': {
      const { workspaceRoot, ...rest } = params as WorkspaceScoped<{
        items: { newPath: string; oldPath: string }[];
      }>;
      await guardLegacyMutation(
        workspaceRoot,
        rest.items.flatMap((item) => [item.oldPath, item.newPath]),
      );
      return moveLocalFiles(rest);
    }

    case 'renameLocalFile': {
      const { workspaceRoot, ...rest } = params as WorkspaceScoped<{
        newName: string;
        path: string;
      }>;
      await guardLegacyMutation(workspaceRoot, [rest.path]);
      return renameLocalFile(rest);
    }

    case 'writeLocalFile': {
      const { workspaceRoot, ...rest } = params as WorkspaceScoped<{
        content: string;
        path: string;
      }>;
      await guardLegacyMutation(workspaceRoot, [rest.path]);
      return writeLocalFile(rest);
    }

    case 'createLocalFile': {
      const { workspaceRoot, ...rest } = params as WorkspaceScoped<CreateFileParams>;
      await guardMutation(workspaceRoot, [rest.path]);
      return createLocalFile(rest);
    }

    case 'createLocalDirectory': {
      const { workspaceRoot, ...rest } = params as WorkspaceScoped<CreateDirectoryParams>;
      await guardMutation(workspaceRoot, [rest.path]);
      return createLocalDirectory(rest);
    }

    case 'copyLocalFiles': {
      const { workspaceRoot, ...rest } = params as WorkspaceScoped<CopyFilesParams>;
      await guardMutation(
        workspaceRoot,
        rest.items.flatMap((item) =>
          item.targetPath === undefined ? [item.sourcePath] : [item.sourcePath, item.targetPath],
        ),
      );
      return copyLocalFiles(rest);
    }

    // Never falls back to a hard delete: a host without a recoverable trash
    // refuses, so a remote "delete" can always be undone.
    case 'trashLocalFiles': {
      const { workspaceRoot, ...rest } = params as WorkspaceScoped<TrashLocalFilesParams>;
      if (!deps.trashLocalFiles) throw new Error(TRASH_UNSUPPORTED_MESSAGE);
      await guardMutation(workspaceRoot, rest.paths);
      return deps.trashLocalFiles(rest);
    }

    case 'createDeviceSecretRequest':
    case 'deliverDeviceSecret':
    case 'typeDeviceSecret':
    case 'cancelDeviceSecretRequest':
    case 'pairDeviceSecretClient': {
      const broker = deps.deviceSecret;
      if (!broker) throw new Error(DEVICE_SECRET_UNSUPPORTED_MESSAGE);
      if (method === 'createDeviceSecretRequest')
        return broker.create(params as Parameters<typeof broker.create>[0]);
      if (method === 'deliverDeviceSecret')
        return broker.deliver(params as Parameters<typeof broker.deliver>[0]);
      if (method === 'typeDeviceSecret')
        return broker.type(params as Parameters<typeof broker.type>[0]);
      if (method === 'pairDeviceSecretClient')
        return broker.pair(params as Parameters<typeof broker.pair>[0]);
      return broker.cancel(params as Parameters<typeof broker.cancel>[0]);
    }

    case 'getGitBranch': {
      return getGitBranch((params as { path: string }).path);
    }

    case 'getLinkedPullRequest': {
      return getLinkedPullRequest(
        params as {
          branch: string;
          path: string;
          pullRequestNumber?: number;
          state?: 'all' | 'open';
        },
      );
    }

    case 'getPullRequestDetail': {
      return getPullRequestDetail(params as { coreOnly?: boolean; number: number; path: string });
    }
    case 'getPullRequestActivity': {
      return getPullRequestActivity(params as { number: number; path: string });
    }

    case 'getPullRequestMergeContext': {
      return getPullRequestMergeContext(
        params as {
          baseRefName: string;
          headRefOid: string;
          number: number;
          path: string;
          repo: { name: string; owner: string };
        },
      );
    }

    case 'runPullRequestAction': {
      return runPullRequestAction(
        params as { action: GitPullRequestAction; number: number; path: string },
      );
    }

    case 'runPullRequestActionByUrl': {
      return runPullRequestAction(
        params as { action: GitPullRequestAction; number: number; path: string; url: string },
      );
    }

    case 'getGitWorkingTreeStatus': {
      return getGitWorkingTreeStatus((params as { path: string }).path);
    }

    case 'getGitWorkingTreeFiles': {
      // The client persists this overlay. A failed or timed-out `git status`
      // must reject (the gateway answers the client with nothing), not report
      // a confirmed clean working tree — same contract as the desktop GitCtr.
      return getGitWorkingTreeFiles((params as { path: string }).path, { throwOnError: true });
    }

    case 'getGitWorkingTreePatches': {
      return getGitWorkingTreePatches((params as { path: string }).path);
    }

    case 'getGitBranchDiff': {
      return getGitBranchDiff(params as { baseRef?: string; path: string });
    }

    case 'getGitAheadBehind': {
      const { branch, path } = params as { branch?: string; path: string };
      return getGitAheadBehind(path, { branch });
    }

    case 'listGitBranches': {
      return listGitBranches((params as { path: string }).path);
    }

    case 'listGitRemoteBranches': {
      return listGitRemoteBranches((params as { path: string }).path);
    }

    case 'listGitWorktrees': {
      return listGitWorktrees((params as { path: string }).path);
    }

    case 'checkoutGitBranch': {
      return checkoutGitBranch(
        params as { branch: string; create?: boolean; path: string; startPoint?: string },
      );
    }

    case 'renameGitBranch': {
      return renameGitBranch(params as { from: string; path: string; to: string });
    }

    case 'deleteGitBranch': {
      return deleteGitBranch(params as { branch: string; path: string });
    }

    case 'removeGitWorktree': {
      return removeGitWorktree(params as { path: string; worktreePath: string });
    }

    case 'addGitWorktree': {
      return addGitWorktree(
        params as {
          branch: string;
          ownerToken?: string;
          path: string;
          startPoint?: string;
          worktreePath: string;
        },
      );
    }

    // Only the named fields are forwarded: the guard root is the device's own
    // `~/.lobehub/worktrees`, never something a request can widen.
    case 'cleanupOwnedWorktree': {
      const { discard, ownerToken, sourcePath, worktreePath } = params as {
        discard?: boolean;
        ownerToken?: string;
        sourcePath: string;
        worktreePath: string;
      };
      return cleanupOwnedWorktree({
        discard: discard === true,
        ownerToken,
        sourcePath,
        worktreePath,
      });
    }

    case 'restoreOwnedWorktree': {
      const { branch, ownerToken, sourcePath, worktreePath } = params as {
        branch: string;
        ownerToken?: string;
        sourcePath: string;
        worktreePath: string;
      };
      return restoreOwnedWorktree({ branch, ownerToken, sourcePath, worktreePath });
    }

    case 'pullGitBranch': {
      return pullGitBranch(params as { branch?: string; path: string });
    }

    case 'pushGitBranch': {
      return pushGitBranch(params as { branch?: string; path: string });
    }

    case 'revertGitFile': {
      return revertGitFile(params as { filePath: string; path: string });
    }

    // Remote app update: only a client that can update itself (the desktop
    // app) injects these, so the CLI answers with a stable reason instead.
    case 'getAppUpdateState': {
      if (!deps.getAppUpdateState) throw new Error(APP_UPDATE_UNSUPPORTED_MESSAGE);
      return deps.getAppUpdateState();
    }

    case 'checkAppUpdate': {
      if (!deps.checkAppUpdate) throw new Error(APP_UPDATE_UNSUPPORTED_MESSAGE);
      return deps.checkAppUpdate();
    }

    case 'installAppUpdate': {
      if (!deps.installAppUpdate) throw new Error(APP_UPDATE_UNSUPPORTED_MESSAGE);
      return deps.installAppUpdate();
    }

    case 'restartApp': {
      if (!deps.restartApp) throw new Error(APP_UPDATE_UNSUPPORTED_MESSAGE);
      return deps.restartApp();
    }

    // Interactive terminal. All five handlers are host-injected together, so a
    // host that provides none of them refuses every one of these with the same
    // reason instead of exposing a half-working session.
    case 'createTerminalSession': {
      if (!deps.createTerminalSession) throw new Error(TERMINAL_UNSUPPORTED_MESSAGE);
      return deps.createTerminalSession(params as CreateTerminalSessionParams);
    }

    case 'writeTerminal': {
      if (!deps.writeTerminal) throw new Error(TERMINAL_UNSUPPORTED_MESSAGE);
      return deps.writeTerminal(params as WriteTerminalParams);
    }

    case 'readTerminal': {
      if (!deps.readTerminal) throw new Error(TERMINAL_UNSUPPORTED_MESSAGE);
      return deps.readTerminal(params as ReadTerminalParams);
    }

    case 'resizeTerminal': {
      if (!deps.resizeTerminal) throw new Error(TERMINAL_UNSUPPORTED_MESSAGE);
      return deps.resizeTerminal(params as ResizeTerminalParams);
    }

    case 'closeTerminal': {
      if (!deps.closeTerminal) throw new Error(TERMINAL_UNSUPPORTED_MESSAGE);
      return deps.closeTerminal(params as CloseTerminalParams);
    }

    case 'getCliUpdateState': {
      if (!deps.getCliUpdateState) throw new Error(CLI_UPDATE_UNSUPPORTED_MESSAGE);
      return deps.getCliUpdateState();
    }

    case 'checkCliUpdate': {
      if (!deps.checkCliUpdate) throw new Error(CLI_UPDATE_UNSUPPORTED_MESSAGE);
      return deps.checkCliUpdate();
    }

    case 'restartCli': {
      if (!deps.restartCli) throw new Error(CLI_UPDATE_UNSUPPORTED_MESSAGE);
      return deps.restartCli(params as DeviceCliRestartParams);
    }

    case 'installAgentCredential': {
      return runAgentCredentialRpc(deps.installAgentCredential, params);
    }

    case 'removeAgentCredential': {
      return runAgentCredentialRpc(deps.removeAgentCredential, params);
    }

    case 'checkAgentCredential': {
      return runAgentCredentialRpc(deps.checkAgentCredential, params);
    }

    case 'runVisitorFencedRpc': {
      if (!deps.runVisitorFencedRpc) throw new Error(VISITOR_FENCE_UNSUPPORTED_MESSAGE);
      return deps.runVisitorFencedRpc(params as VisitorFencedRpcParams);
    }

    case 'listVisitorDirectories': {
      if (!deps.listVisitorDirectories) throw new Error(VISITOR_FENCE_UNSUPPORTED_MESSAGE);
      return deps.listVisitorDirectories(params as VisitorDirectoriesParams);
    }

    case 'endVisitorSessions': {
      if (!deps.endVisitorSessions) throw new Error(VISITOR_FENCE_UNSUPPORTED_MESSAGE);
      await deps.endVisitorSessions(params as { agentId: string });
      return { success: true };
    }

    case 'removeVisitorDirectory': {
      if (!deps.removeVisitorDirectory) throw new Error(VISITOR_FENCE_UNSUPPORTED_MESSAGE);
      await deps.removeVisitorDirectory(params as { agentId: string; visitorUserId: string });
      return { success: true };
    }

    case 'runManagedCredentialCommand': {
      if (!deps.runManagedCredentialCommand) throw new Error('This is not a managed device');
      if (
        !isPlainRecord(params) ||
        Object.keys(params).length !== 1 ||
        !Object.hasOwn(params, 'ticket') ||
        typeof params.ticket !== 'string' ||
        !params.ticket.length ||
        params.ticket.length > 128
      )
        throw new Error('Invalid managed command request');
      try {
        return await deps.runManagedCredentialCommand(params.ticket);
      } catch {
        // RPC errors are logged. Never forward fetch, validation or spawn exceptions.
        throw new Error('Managed credential command unavailable');
      }
    }

    case 'touchActivity': {
      // Nothing to do here: arriving as an `rpc_request` is the whole effect
      // (`apps/cli/src/commands/connect/handlers.ts` wraps each RPC in
      // `activity.begin()`), so the answer only confirms the device heard it.
      return { ok: true };
    }

    default: {
      throw new Error(`Unknown device RPC method: ${method}`);
    }
  }
};
