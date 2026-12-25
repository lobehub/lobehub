import type {
  DeviceBoundAgentItem,
  DeviceEnroller,
  DeviceRunningSummary,
  DeviceScope,
} from '@lobechat/types';

import {
  createKeepaliveLambdaClient,
  createWorkspaceLambdaClient,
  lambdaClient,
} from '@/libs/trpc/client';
import { type TopicListItem } from '@/services/topic';

type DeviceClient = typeof lambdaClient.device;

/** A running topic on a device, with the member who started it. */
export interface DeviceRunningTopic extends TopicListItem {
  user: DeviceEnroller | null;
}

/**
 * The client a terminal call goes through. A caller that knows the device's
 * scope pins it, so a personal device's shell is reached even while a
 * workspace is active; without one the call follows the active workspace.
 */
let personalClient: ReturnType<typeof createWorkspaceLambdaClient> | undefined;
const terminalClient = (scope?: DeviceScope) =>
  scope === 'personal' ? (personalClient ??= createWorkspaceLambdaClient(null)) : lambdaClient;

/**
 * Single chokepoint for the `device` TRPC router. Components, hooks and stores
 * should call this instead of reaching into `lambdaClient.device.*` directly.
 */
class DeviceService {
  /** All devices the user has registered (incl. offline) + live gateway sessions. */
  listDevices() {
    return lambdaClient.device.listDevices.query();
  }

  /** Redacted list of other members' private devices in the active workspace (admin/owner only). */
  listWorkspacePrivateDevices() {
    return lambdaClient.device.listWorkspacePrivateDevices.query();
  }

  /** Remove another member's private workspace device by its opaque row id (admin/owner only). */
  removeWorkspacePrivateDevice(id: string) {
    return lambdaClient.device.removeWorkspacePrivateDevice.mutate({ id });
  }

  /** Update user-editable device fields (defaultCwd / friendlyName / workingDirs). */
  updateDevice(input: Parameters<DeviceClient['updateDevice']['mutate']>[0]) {
    // Personal devices remain editable while the UI has an active workspace.
    return createWorkspaceLambdaClient(null).device.updateDevice.mutate(input);
  }

  /**
   * Ask a managed cloud device to start. Resolves when the request is
   * accepted, not when the device is online. Routed by the device's own
   * scope, like the other per-device writes.
   */
  wakeManagedDevice({ deviceId, scope }: { deviceId: string; scope: DeviceScope }) {
    const client = scope === 'personal' ? createWorkspaceLambdaClient(null) : lambdaClient;
    return client.device.wakeManagedDevice.mutate({ deviceId });
  }

  /** Forward throttled human interaction so an online cloud machine stays awake while in use. */
  touchDeviceActivity({ deviceId, scope }: { deviceId: string; scope?: DeviceScope }) {
    return terminalClient(scope).device.touchDeviceActivity.mutate({ deviceId });
  }

  /** Fixed workspace agents pinning a workspace device (blocks remove / make private). */
  getFixedAgentBindings(deviceId: string) {
    return lambdaClient.device.getFixedAgentBindings.query({ deviceId });
  }

  /** Update user-editable fields of a workspace-enrolled device (workspace-scoped write). */
  updateWorkspaceDevice(input: Parameters<DeviceClient['updateWorkspaceDevice']['mutate']>[0]) {
    return lambdaClient.device.updateWorkspaceDevice.mutate(input);
  }

  /** Add (or move to the front) one recent working dir on a workspace device. */
  addWorkspaceDeviceWorkingDir(
    input: Parameters<DeviceClient['addWorkspaceDeviceWorkingDir']['mutate']>[0],
  ) {
    return lambdaClient.device.addWorkspaceDeviceWorkingDir.mutate(input);
  }

  /** Remove one recent working dir from a workspace device. */
  removeWorkspaceDeviceWorkingDir(
    input: Parameters<DeviceClient['removeWorkspaceDeviceWorkingDir']['mutate']>[0],
  ) {
    return lambdaClient.device.removeWorkspaceDeviceWorkingDir.mutate(input);
  }

  /**
   * Check whether a path exists on a device and is a directory (via the device's
   * `statPath` RPC). Returns `null` when the device is unreachable — callers
   * treat "can't verify" as non-blocking.
   */
  /**
   * Conversations running in `path` on `deviceId` (every member's, in a
   * workspace). Read from the database, so an offline device still answers.
   */
  countRunningTopicsInDirectory(deviceId: string, path: string): Promise<number> {
    return lambdaClient.device.countRunningTopicsInDirectory.query({ deviceId, path });
  }

  statPath(deviceId: string, path: string) {
    return lambdaClient.device.statPath.query({ deviceId, path });
  }

  /** Browse folders on the execution device, including cursor pagination. */
  browseDirectory(input: Parameters<DeviceClient['browseDirectory']['query']>[0]) {
    return lambdaClient.device.browseDirectory.query(input);
  }

  /** Create a folder inside the directory a remote folder picker is browsing. */
  createDirectory(input: Parameters<DeviceClient['createDirectory']['mutate']>[0]) {
    return lambdaClient.device.createDirectory.mutate(input);
  }

  /** Probe whether an agent platform (openclaw / hermes) is available on a device. */
  checkCapability(input: Parameters<DeviceClient['checkCapability']['query']>[0]) {
    return lambdaClient.device.checkCapability.query(input);
  }

  /** Fetch the agent profile (title / description / avatar) from a device platform. */
  getAgentProfile(input: Parameters<DeviceClient['getAgentProfile']['query']>[0]) {
    return lambdaClient.device.getAgentProfile.query(input);
  }

  /** Newest release of an agent CLI; `latestVersion` is `null` when unknown. */
  getAgentCliLatestVersion(agentType: string) {
    return lambdaClient.device.getAgentCliLatestVersion.query({ agentType });
  }

  /** Start installing an agent CLI on a device; the device returns the running job. */
  startAgentCliInstall(input: Parameters<DeviceClient['startAgentCliInstall']['mutate']>[0]) {
    return lambdaClient.device.startAgentCliInstall.mutate(input);
  }

  /** Start updating an agent CLI on a device; the device returns the running job. */
  startAgentCliUpdate(input: Parameters<DeviceClient['startAgentCliUpdate']['mutate']>[0]) {
    return lambdaClient.device.startAgentCliUpdate.mutate(input);
  }

  /** The latest agent CLI install or update on a device, for polling a running one. */
  getAgentCliJob(input: Parameters<DeviceClient['getAgentCliJob']['query']>[0]) {
    return lambdaClient.device.getAgentCliJob.query(input);
  }

  /** Scan a device for every known heterogeneous agent type in one pass. */
  scanAgents(input: Parameters<DeviceClient['scanAgents']['query']>[0]) {
    return lambdaClient.device.scanAgents.query(input);
  }

  /** Topics running on a device right now, and the agents routed to it. */
  getDeviceActivity(
    input: Parameters<DeviceClient['getDeviceActivity']['query']>[0],
  ): Promise<{ agents: DeviceBoundAgentItem[]; runningTopics: DeviceRunningTopic[] }> {
    // Same row shape `topicService.queryTopics` serves; its DB-side type differs
    // only in how timestamps are declared.
    return lambdaClient.device.getDeviceActivity.query(input) as any;
  }

  /**
   * The device each agent runs on for the caller, resolved server-side in one
   * read. Agents that route to no device (sandbox, none, auto, unbound) are
   * absent from the result.
   */
  getAgentDeviceBindings(agentIds: string[]): Promise<Record<string, string>> {
    return lambdaClient.device.getAgentDeviceBindings.query({ agentIds });
  }

  /** Running-topic count and the members behind it, for every device in the list. */
  /** Own devices in the active pool against the plan limit; `limit: null` = no limit. */
  getOwnDeviceQuota(
    scope?: 'personal' | 'workspace',
  ): Promise<{ count: number; limit: number | null }> {
    return lambdaClient.device.getOwnDeviceQuota.query(scope ? { scope } : undefined);
  }

  getRunningSummary(): Promise<DeviceRunningSummary[]> {
    return lambdaClient.device.getRunningSummary.query();
  }

  /** Live tunnel links, optionally narrowed to one device. */
  listTunnels(input?: Parameters<DeviceClient['listTunnels']['query']>[0]) {
    return lambdaClient.device.listTunnels.query(input);
  }

  /** Expose a port on a device and get back a link, ready to open. */
  createTunnel(input: Parameters<DeviceClient['createTunnel']['mutate']>[0]) {
    return lambdaClient.device.createTunnel.mutate(input);
  }

  /**
   * Mint the one-shot token that opens an existing link. Called per click:
   * tokens are short-lived and never stored alongside the link.
   */
  openTunnel(input: Parameters<DeviceClient['openTunnel']['mutate']>[0]) {
    return lambdaClient.device.openTunnel.mutate(input);
  }

  /** Ports the device is listening on; `null` when it can't answer. */
  listListeningPorts(input: Parameters<DeviceClient['listListeningPorts']['query']>[0]) {
    return lambdaClient.device.listListeningPorts.query(input);
  }

  /** The device's reported paths and runtime info (home, desktop, shell, ...). */
  getDeviceSystemInfo(input: Parameters<DeviceClient['getDeviceSystemInfo']['query']>[0]) {
    return lambdaClient.device.getDeviceSystemInfo.query(input);
  }

  /** Native runtimes of the connection an agent run on the device reaches. */
  getAgentRunRuntimes(input: Parameters<DeviceClient['getAgentRunRuntimes']['query']>[0]) {
    return lambdaClient.device.getAgentRunRuntimes.query(input);
  }

  /** Where the device's desktop app update stands; never starts a check. */
  getAppUpdateState(input: Parameters<DeviceClient['getAppUpdateState']['query']>[0]) {
    return lambdaClient.device.getAppUpdateState.query(input);
  }

  /** Start an update check on the device; a found update downloads on its own. */
  checkAppUpdate(input: Parameters<DeviceClient['checkAppUpdate']['mutate']>[0]) {
    return lambdaClient.device.checkAppUpdate.mutate(input);
  }

  /** Restart the device's desktop app into its downloaded update. */
  installAppUpdate(input: Parameters<DeviceClient['installAppUpdate']['mutate']>[0]) {
    return lambdaClient.device.installAppUpdate.mutate(input);
  }

  restartApp(input: Parameters<DeviceClient['restartApp']['mutate']>[0]) {
    return lambdaClient.device.restartApp.mutate(input);
  }

  /** Read CLI maintenance state without checking the release registry. */
  getCliUpdateState(input: Parameters<DeviceClient['getCliUpdateState']['query']>[0]) {
    return lambdaClient.device.getCliUpdateState.query(input);
  }

  checkCliUpdate(input: Parameters<DeviceClient['checkCliUpdate']['mutate']>[0]) {
    return lambdaClient.device.checkCliUpdate.mutate(input);
  }

  restartCli(input: Parameters<DeviceClient['restartCli']['mutate']>[0]) {
    return lambdaClient.device.restartCli.mutate(input);
  }

  /**
   * Interactive terminal on the device. `createTerminalSession` opens a PTY and
   * the rest drive it: `writeTerminal` for input, `readTerminal` to drain
   * output from a cursor, `resizeTerminal` when the panel changes size and
   * `closeTerminal` to end it. Polling rather than streaming is deliberate —
   * see `@lobechat/device-control`'s terminal types.
   */
  createTerminalSession(
    input: Parameters<DeviceClient['createTerminalSession']['mutate']>[0],
    scope?: DeviceScope,
  ) {
    return terminalClient(scope).device.createTerminalSession.mutate(input);
  }

  writeTerminal(
    input: Parameters<DeviceClient['writeTerminal']['mutate']>[0],
    scope?: DeviceScope,
  ) {
    return terminalClient(scope).device.writeTerminal.mutate(input);
  }

  getShellCommandStatus(
    input: Parameters<DeviceClient['getShellCommandStatus']['mutate']>[0],
    scope?: DeviceScope,
  ) {
    return terminalClient(scope).device.getShellCommandStatus.mutate(input);
  }

  killShellCommand(
    input: Parameters<DeviceClient['killShellCommand']['mutate']>[0],
    scope?: DeviceScope,
  ) {
    return terminalClient(scope).device.killShellCommand.mutate(input);
  }

  readTerminal(input: Parameters<DeviceClient['readTerminal']['mutate']>[0], scope?: DeviceScope) {
    return terminalClient(scope).device.readTerminal.mutate(input);
  }

  resizeTerminal(
    input: Parameters<DeviceClient['resizeTerminal']['mutate']>[0],
    scope?: DeviceScope,
  ) {
    return terminalClient(scope).device.resizeTerminal.mutate(input);
  }

  closeTerminal(
    input: Parameters<DeviceClient['closeTerminal']['mutate']>[0],
    options: { scope?: DeviceScope } = {},
  ) {
    return terminalClient(options.scope).device.closeTerminal.mutate(input);
  }

  /**
   * A `closeTerminal` that still arrives after the page is gone, for ending a
   * shell from `pagehide`, when an ordinary request is cancelled with the tab.
   * Prepare it while the page is alive: only a call made from the ready closer
   * starts its request before the page unloads.
   */
  async prepareCloseTerminalOnUnload(scope?: DeviceScope) {
    const client = await createKeepaliveLambdaClient(scope === 'personal' ? null : undefined);
    return (input: Parameters<DeviceClient['closeTerminal']['mutate']>[0]) =>
      client.device.closeTerminal.mutate(input);
  }

  /** The device's recent CPU / memory / load history, bucketed for charting. */
  getMetricSeries(deviceId: string, scope?: DeviceScope) {
    return lambdaClient.deviceMetric.getSeries.query({ deviceId, scope });
  }

  /** Revoke a link. */
  /** Members other than the device's managers allowed to run commands on a workspace device. */
  listExecGrants(deviceId: string) {
    return lambdaClient.device.listDeviceExecGrants.query({ deviceId });
  }

  /** Allow a workspace member to run commands on a device; granting again replaces the old grant. */
  grantExec(input: Parameters<DeviceClient['grantDeviceExec']['mutate']>[0]) {
    return lambdaClient.device.grantDeviceExec.mutate(input);
  }

  /** Withdraw a member's permission to run commands on a device. */
  revokeExec(input: Parameters<DeviceClient['revokeDeviceExec']['mutate']>[0]) {
    return lambdaClient.device.revokeDeviceExec.mutate(input);
  }

  /** Approve or reject a member's pending request to run commands on a device. */
  decideExec(input: Parameters<DeviceClient['decideDeviceExec']['mutate']>[0]) {
    return lambdaClient.device.decideDeviceExec.mutate(input);
  }

  revokeTunnel(input: Parameters<DeviceClient['revokeTunnel']['mutate']>[0]) {
    return lambdaClient.device.revokeTunnel.mutate(input);
  }
}

export const deviceService = new DeviceService();
