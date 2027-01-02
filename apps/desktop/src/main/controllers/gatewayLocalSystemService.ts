import {
  assertOutsideProtectedRoots,
  defaultAgentCredentialRootDir,
  localSystemToolGuardedPaths,
} from '@lobechat/device-control/agent-credentials';
import { defaultVaultFilesRootDir } from '@lobechat/device-control/vault-files';
import type { ILocalSystemService } from '@lobechat/tool-runtime';

import type LocalFileCtr from './LocalFileCtr';
import type ShellCommandCtr from './ShellCommandCtr';

const guardProtectedRoots = async (apiName: string, params: unknown, homeDir?: string) => {
  const targets = localSystemToolGuardedPaths(apiName, params);
  if (targets.length === 0) return;
  await assertOutsideProtectedRoots(targets, [
    defaultAgentCredentialRootDir(homeDir),
    defaultVaultFilesRootDir(homeDir),
  ]);
};

/**
 * The `LocalSystemExecutionRuntime` service behind gateway tool calls: a thin
 * adapter over the desktop's file and shell controllers, plus the agent file
 * scan the server asks for on file tools (`@lobechat/device-control`, loaded
 * on first use like the device RPC dispatcher).
 */
export const createGatewayLocalSystemService = (
  local: LocalFileCtr,
  shell: ShellCommandCtr,
  homeDir?: string,
): ILocalSystemService => ({
  discoverAgentFiles: async (params) =>
    (await import('@lobechat/device-control')).discoverAgentFiles(params),
  editLocalFile: async (p) => {
    await guardProtectedRoots('editLocalFile', p, homeDir);
    return local.handleEditFile(p);
  },
  getCommandOutput: (p) => shell.handleGetCommandOutput(p),
  globFiles: async (p) => {
    await guardProtectedRoots('globFiles', p, homeDir);
    return local.handleGlobFiles(p);
  },
  grepContent: async (p) => {
    await guardProtectedRoots('grepContent', p, homeDir);
    return local.handleGrepContent(p);
  },
  killCommand: (p) => shell.handleKillCommand(p),
  listLocalFiles: async (p) => {
    await guardProtectedRoots('listLocalFiles', p, homeDir);
    return local.listLocalFiles(p);
  },
  moveLocalFiles: async (p) => {
    await guardProtectedRoots('moveLocalFiles', p, homeDir);
    return local.handleMoveFiles(p);
  },
  readLocalFile: async (p) => {
    await guardProtectedRoots('readLocalFile', p, homeDir);
    return local.readFile(p);
  },
  readLocalFiles: async (p) => {
    await guardProtectedRoots('readLocalFiles', p, homeDir);
    return local.readFiles(p);
  },
  renameLocalFile: async (p) => {
    await guardProtectedRoots('renameLocalFile', p, homeDir);
    return local.handleRenameFile(p);
  },
  runCommand: (p) => shell.handleRunCommand(p),
  searchLocalFiles: async (p) => {
    await guardProtectedRoots('searchLocalFiles', p, homeDir);
    return local.handleLocalFilesSearch(p);
  },
  writeFile: async (p) => {
    await guardProtectedRoots('writeFile', p, homeDir);
    return local.handleWriteFile(p);
  },
});
