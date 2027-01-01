import type { DeviceControlDeps } from '@lobechat/device-control';
import {
  checkAgentCredential,
  defaultAgentCredentialRootDir,
  installAgentCredential,
  removeAgentCredential,
} from '@lobechat/device-control/agent-credentials';
import {
  defaultVaultFilesRootDir,
  executeOwnCredentialCommand,
  sweepStaleVaultFiles,
} from '@lobechat/device-control/vault-files';
import { app as electronApp } from 'electron';

import type { App } from '@/core/App';
import { getRemoteTerminalDeps } from '@/modules/terminal/remote';
import { updaterConfig } from '@/modules/updater/configs';
import { createRemoteAppUpdateDeps } from '@/modules/updater/remoteUpdate';
import DeviceSecretSrv from '@/services/deviceSecretSrv';
import GatewayConnectionService from '@/services/gatewayConnectionSrv';
import { createLogger } from '@/utils/logger';
import { relaunchApp } from '@/utils/relaunchApp';

import { redeemCredentialCommand, type ServerAuth } from './gatewayDeviceServerCalls';
import HeterogeneousAgentCtr from './HeterogeneousAgentCtr';
import LocalFileCtr from './LocalFileCtr';
import McpCtr from './McpCtr';

const logger = createLogger('controllers:GatewayConnectionCtr');
const sweptVaultRoots = new Set<string>();

/**
 * Desktop handlers for the shared `@lobechat/device-control` dispatcher, the
 * device RPCs a server sends this machine through the device gateway. Each
 * handler looks its controller up when it runs.
 */
export const createDesktopDeviceControlDeps = (
  app: App,
  getServerAuth?: () => Promise<ServerAuth | null>,
): DeviceControlDeps => {
  const localFileCtr = () => app.getController(LocalFileCtr);
  const service = () => app.getService(GatewayConnectionService);
  const deviceSecret = () => app.getService(DeviceSecretSrv).gatewayDeps();
  let credentialCommandBusy = false;

  // Provider credentials for heterogeneous agent runs. The store is shared with
  // `lh connect` on this machine, and `executeGatewayAgentRun` applies it.
  const credentialStore = () => {
    const homeDir = electronApp.getPath('home');
    return {
      homeDir,
      rootDir: defaultAgentCredentialRootDir(homeDir),
      vaultFilesRootDir: defaultVaultFilesRootDir(homeDir),
    };
  };

  // Sweep any staged vault files left behind by a prior crash once per root.
  const vaultRoot = credentialStore().vaultFilesRootDir;
  if (!sweptVaultRoots.has(vaultRoot)) {
    sweptVaultRoots.add(vaultRoot);
    void sweepStaleVaultFiles(vaultRoot).catch(() => {});
  }

  return {
    approveProjectRoot: async (root) => {
      try {
        await app.localFileProtocolManager.approveIndexedProjectRoot(root);
      } catch (error) {
        logger.error(`Failed to approve project preview root ${root}:`, error);
      }
    },
    // Workspace share (server-driven enroll/unenroll RPCs): the service owns
    // the gateway connections, so both handlers route straight to it.
    // One-time device secrets (ASC/1): this device signs requests and types what arrives sealed.
    deviceSecret: {
      cancel: (params) => deviceSecret().cancel(params),
      create: (params) => deviceSecret().create(params),
      deliver: (params) => deviceSecret().deliver(params),
      pair: (params) => deviceSecret().pair(params),
      type: (params) => deviceSecret().type(params),
    },
    enrollWorkspace: (params) => service().enrollWorkspace(params),
    // File RPCs refuse paths inside the store (and moving the trees around it).
    // The terminal and agent tools are not file RPCs and are not covered.
    agentCredentialRootDir: credentialStore().rootDir,
    vaultFilesRootDir: credentialStore().vaultFilesRootDir,
    ...(getServerAuth
      ? {
          runManagedCredentialCommand: async (ticket: string) => {
            const failure = { error: 'Managed credential command unavailable', success: false };
            if (credentialCommandBusy) return failure;
            credentialCommandBusy = true;
            try {
              const auth = await getServerAuth().catch(() => null);
              if (!auth?.token) return failure;
              const redeemed = await redeemCredentialCommand(ticket, auth);
              if (!redeemed) return failure;
              return await executeOwnCredentialCommand(redeemed, {
                vaultFilesRootDir: credentialStore().vaultFilesRootDir,
              });
            } catch {
              return failure;
            } finally {
              credentialCommandBusy = false;
            }
          },
        }
      : {}),
    checkAgentCredential: (params) => checkAgentCredential(params, credentialStore()),
    installAgentCredential: (params) => installAgentCredential(params, credentialStore()),
    removeAgentCredential: (params) => removeAgentCredential(params, credentialStore()),
    getLocalFilePreview: (params) => localFileCtr().getLocalFilePreview(params),
    isExportRootApproved: (root) => app.localFileProtocolManager.hasApprovedWorkspaceRoot(root),
    readExternalAssetForPublish: (params) => localFileCtr().readExternalAssetForPublish(params),
    copyAssetForPublish: (params) => localFileCtr().copyAssetForPublish(params),
    getProjectFileIndex: (params) => localFileCtr().getProjectFileIndex(params),
    listHeterogeneousAgentModels: (params) =>
      app.getController(HeterogeneousAgentCtr).listModels(params),
    // A server that can't reach an MCP server itself lists its tools here
    listMcpTools: (params) => app.getController(McpCtr).listToolsForGateway(params),
    // ...and reads the MCP Apps view of a result its call produced here
    readMcpUiResource: (params) => app.getController(McpCtr).readUiResourceForGateway(params),
    searchProjectFiles: (params) => localFileCtr().searchProjectFiles(params),
    // Remote "delete" goes to this machine's trash (`shell.trashItem`), same
    // as the local Files tree, so it stays recoverable.
    trashLocalFiles: (params) => localFileCtr().trashLocalFiles(params),
    unenrollWorkspace: (params) => service().unenrollWorkspace(params),
    // Skill-archive cache (`prepareSkillDirectory` RPC): reuse LocalFileCtr's
    // deps so gateway-prepared skills share one cache with the renderer-IPC path.
    ...localFileCtr().getSkillDirectoryDeps(),
    // Remote app update from the web device page, over the same updater the
    // local "Check for updates" menu drives.
    ...createRemoteAppUpdateDeps({
      currentVersion: electronApp.getVersion(),
      enabled: updaterConfig.enableAppUpdate,
      getUpdater: () => app.getUpdaterManager(),
      relaunch: () => relaunchApp(app),
    }),
    ...getRemoteTerminalDeps(),
  };
};
