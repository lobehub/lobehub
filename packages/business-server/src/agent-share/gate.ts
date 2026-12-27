import type { AgentShareVisitorContext } from '@lobechat/types';

import type { AgentShareGate, ShareGateToolSet } from '@/server/services/aiAgent/shareGate/types';

/**
 * What a shared agent's visitor run may reach: which tools, skills and extensions the share
 * grants, and which calls it blocks. The rules belong to the deployment that ships agent sharing.
 *
 * The defaults grant nothing, so a run that somehow carries a share gate on a deployment without
 * sharing is refused rather than run with the creator's full access.
 */
const unavailable = () => new Error('Agent sharing is not available on this deployment');

/** Keep the plugin ids the share grants. */
export const filterPluginsByShareGate = (
  _pluginIds: string[],
  _gate: AgentShareGate,
): string[] => [];

/** Keep the skill ids the share grants. */
export const filterSkillsByShareGate = (_skillIds: string[], _gate: AgentShareGate): string[] => [];

/** Builtins a share turns on for the visitor without the agent enabling them. */
export const getShareGrantActivatedPluginIds = (_gate: AgentShareGate): string[] => [];

/** MCP servers, connections and installed plugins the share grants. */
export const getShareGrantedExtensionIds = (_gate: AgentShareGate): Set<string> => new Set();

/** Whether the run may fall back to a cloud sandbox when it has no device. */
export const shareGateGrantsCloudSandbox = (_gate: AgentShareGate): boolean => false;

/** Prune the assembled tool set, in place, to what the share grants. */
export const applyShareGateToToolSet = (
  _toolSet: ShareGateToolSet,
  _gate: AgentShareGate,
): void => {
  throw unavailable();
};

/** Re-fit the activator, in place, after a tool was dropped from a share run's tool set. */
export const applyShareGateToActivator = (_toolSet: ShareGateToolSet): void => {
  throw unavailable();
};

/** Checked on every builtin call a visitor run makes, whatever the model was offered. */
export const isShareBlockedBuiltinDispatch = (
  _visitor: AgentShareVisitorContext,
  _identifier: string,
  _apiName: string,
  _args?: unknown,
): boolean => true;
