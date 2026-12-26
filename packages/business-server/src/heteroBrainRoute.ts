import type { AgentRunCredential } from '@lobechat/types';

import type { ManagedDeviceScope } from './managedDevice';

/**
 * Brain-Hand routing seam for locked-down heterogeneous CLI runs (Claude Code).
 * The open-source build returns `undefined` (classic single-node execution);
 * Cloud overrides `@/business/server/heteroBrainRoute` to route coding-plan
 * Claude Code runs onto hidden platform-managed Brain nodes while executing
 * file/shell tools on the user's chosen Hand target via `lobe_cc` MCP tools.
 */

export interface HeteroBrainRouteRequest extends ManagedDeviceScope {
  /** Topic-pinned or agent-default run account id, when any. */
  accountId?: string;
  agentId: string;
  /** The heterogeneous agent type, e.g. `claude-code`. */
  agentType: string;
  /** Selected Hand device id (when Hand is a device); undefined for sandbox/none. */
  handDeviceId?: string;
  operationId: string;
}

export interface HeteroBrainRoute {
  /** Gateway device id of the hidden Brain node where the CLI runs. */
  brainDeviceId: string;
  /** Gateway workspace pool of the Brain node (`undefined` for personal scope). */
  brainDeviceWorkspaceId?: string;
  /**
   * Brain-Hand execution transport:
   * - `'device-exec'` (default): native CLI harness in isolated empty scratch cwd
   *   with pre-bound `lh device exec|read|edit|write|cp` and mandatory relay credential.
   * - `'hand-proxy'`: legacy `--tools ""` + `lobe_cc` MCP proxy mode.
   */
  mode?: 'device-exec' | 'hand-proxy';
  /** Optional purchase/account id for `runAccount` bookkeeping. */
  planPurchaseId?: string;
  /** In-memory run credential for the Brain node (never sent to the Hand). */
  runCredential?: AgentRunCredential;
}

export const resolveHeteroBrainRoute = async (
  _request: HeteroBrainRouteRequest,
): Promise<HeteroBrainRoute | undefined> => undefined;
