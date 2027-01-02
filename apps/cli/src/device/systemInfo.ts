import os from 'node:os';
import path from 'node:path';

import { BROWSER_IDENTIFIER } from '@lobechat/device-control/agent-browser';
import { COMPUTER_USE_IDENTIFIER } from '@lobechat/device-control/computer-use';
import type { DeviceSystemInfo } from '@lobechat/device-gateway-client';
import { resolveHeteroSpawnCommand } from '@lobechat/heterogeneous-agents/resolveCliCommand';
import type { RuntimeProbeCache } from '@lobechat/heterogeneous-agents/runtimeProbeCache';
import { CodexAppServerClient } from '@lobechat/heterogeneous-agents/spawn';
import { getShellInfo } from '@lobechat/local-file-shell';
import {
  CODEX_ACCOUNT_ROUTING_RUNTIME,
  CODEX_COLLABORATION_MODE_RUNTIME,
  CODEX_HOSTED_LOGIN_RUNTIME,
  DENY_TOOL_PERMISSIONS_RUNTIME,
  HETERO_ANTIGRAVITY_LOCAL_PROXY_RUNTIME,
  HETERO_BRAIN_EGRESS_PROXY_RUNTIME,
  HETERO_BRAIN_EXEC_RUNTIME,
  HETERO_BRAIN_LOCAL_PROXY_RUNTIME,
  HETERO_CALLER_TOOLS_RUNTIME,
  HETERO_CODEX_LOCAL_PROXY_RUNTIME,
  HETERO_HAND_PROXY_RUNTIME,
  OWN_RUN_CREDENTIALS_RUNTIME,
  VISITOR_FENCE_RUNTIME,
} from '@lobechat/types';

import { resolveCliDirName } from '../constants/identity';
import { cliVersion } from '../pkg';
import type { BrowserDevice } from '../tools/browser';
import type { ComputerUseDevice } from '../tools/computerUse';
import { visitorFences } from './visitorFence';

/**
 * Checks the currently resolved Codex binary without creating a conversation.
 *
 * Use when:
 * - Reporting native runtime support to a connected gateway.
 * Expects:
 * - The same binary resolution and PATH as ordinary CLI dispatch.
 * Returns:
 * - False for missing, incompatible, malformed, or stalled native handshakes.
 *
 * Call stack:
 * registerConnectCommand -> connect capabilities
 * bindGatewayClientHandlers
 *   -> {@link collectSystemInfo}
 *     -> {@link supportsNativeCodex}
 *       -> {@link resolveHeteroSpawnCommand}
 *       -> {@link CodexAppServerClient.connect}
 */
async function supportsNativeCodex(): Promise<boolean> {
  let client: CodexAppServerClient | undefined;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Device discovery has a 10-second budget. Bound binary resolution and handshake
  // together so a broken installation cannot block unrelated device tools.
  // Cold Codex startup can exceed 3 seconds; reserve 6 seconds below the gateway budget.
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve(false);
    }, 6000);
  });
  const probe = async () => {
    try {
      const resolved = await resolveHeteroSpawnCommand('codex');
      // A late resolver must not create a subprocess after the caller has timed out.
      if (expired) return false;
      client = new CodexAppServerClient({
        clientVersion: cliVersion,
        commandPath: resolved.command,
        cwd: process.cwd(),
        env: { ...process.env, ...(resolved.pathEnv ? { PATH: resolved.pathEnv } : {}) },
      });
      const response = await client.connect();
      return typeof response?.userAgent === 'string' && response.userAgent.length > 0;
    } catch {
      return false;
    }
  };
  try {
    return await Promise.race([probe(), deadline]);
  } finally {
    clearTimeout(timer);
    // The probe owns only its handshake process, never a user's native session.
    client?.close();
  }
}

/**
 * Native agent runtimes the resolved binaries support; one handshake per call.
 * `codex-collaboration-mode-v1` says this `lh` also takes the Codex Plan switch.
 * `codex-hosted-login-v1` says it signs Codex in with a login sent with the run.
 * `codex-account-routing-v1` does not depend on the binary: this `lh` checks a
 * Codex run's routed account against its login, so an account pool may use it.
 * `deny-tool-permissions-v1` does not either: this `lh` honors a run's
 * `denyToolPermissions`, so a share visitor's Claude Code run may go here.
 */
export async function probeNativeRuntimes(): Promise<string[]> {
  const always = [
    CODEX_ACCOUNT_ROUTING_RUNTIME,
    DENY_TOOL_PERMISSIONS_RUNTIME,
    HETERO_ANTIGRAVITY_LOCAL_PROXY_RUNTIME,
    HETERO_BRAIN_EGRESS_PROXY_RUNTIME,
    HETERO_BRAIN_EXEC_RUNTIME,
    HETERO_BRAIN_LOCAL_PROXY_RUNTIME,
    HETERO_CALLER_TOOLS_RUNTIME,
    HETERO_CODEX_LOCAL_PROXY_RUNTIME,
    HETERO_HAND_PROXY_RUNTIME,
    OWN_RUN_CREDENTIALS_RUNTIME,
  ];
  const [codex, visitorFence] = await Promise.all([
    supportsNativeCodex(),
    visitorFences.isSupported(),
  ]);
  return [
    ...(codex
      ? ['codex-app-server-v1', CODEX_COLLABORATION_MODE_RUNTIME, CODEX_HOSTED_LOGIN_RUNTIME]
      : []),
    ...always,
    ...(visitorFence ? [VISITOR_FENCE_RUNTIME] : []),
  ];
}

/**
 * The answer to a gateway `system_info_request`: host paths and live native capabilities.
 * `supportedTools` lists the opt-in tools this device can run; the server refuses those
 * tools on a device that does not list them. `supportedToolCallTypes` tells it this
 * client runs tunneled MCP calls, which older CLIs mis-dispatched by apiName.
 *
 * Use when: a gateway requests this connection's current system information.
 * Expects: local paths and binary resolution belong to this connect process.
 * Returns: system information even when Codex is unavailable.
 *
 * Call stack:
 * bindGatewayClientHandlers -> {@link collectSystemInfo}
 *   -> RuntimeProbeCache.get -> {@link probeNativeRuntimes} -> {@link supportsNativeCodex}
 */
export async function collectSystemInfo(
  nativeRuntimes: RuntimeProbeCache,
  computerUse?: ComputerUseDevice,
  browser?: BrowserDevice,
): Promise<DeviceSystemInfo> {
  const supportedTools = [
    ...(computerUse ? [COMPUTER_USE_IDENTIFIER] : []),
    ...(browser ? [BROWSER_IDENTIFIER] : []),
  ];
  const home = os.homedir();
  const platform = process.platform;
  const videosDir = platform === 'linux' ? 'Videos' : 'Movies';

  return {
    arch: os.arch(),
    // Tell the server-side prompt builder which shell runCommand spawns here.
    defaultShell: (await getShellInfo()).displayName,
    desktopPath: path.join(home, 'Desktop'),
    documentsPath: path.join(home, 'Documents'),
    downloadsPath: path.join(home, 'Downloads'),
    homePath: home,
    musicPath: path.join(home, 'Music'),
    picturesPath: path.join(home, 'Pictures'),
    supportedAgentRuntimes: await nativeRuntimes.get(),
    // Tunneled MCP calls run with their MCP Apps options, and views are read
    // here (`readMcpUiResource`), so the server keeps a result's view.
    supportedMcpFeatures: ['apps'],
    // Tunneled MCP calls (stdio / local-network servers) run on this machine.
    supportedToolCallTypes: ['tool', 'mcp'],
    ...(supportedTools.length > 0 && { supportedTools }),
    userDataPath: path.join(home, resolveCliDirName()),
    videosPath: path.join(home, videosDir),
    workingDirectory: process.cwd(),
  };
}
