import type { AgentShareGate, ShareGateToolSet } from './types';

const grantedIds = ({ shareConfig }: AgentShareGate) =>
  new Set((shareConfig.toolGrants ?? []).map(({ identifier }) => identifier));

/**
 * Stand-in for the `@/business/server/agent-share/gate` slot in pipeline tests: a tool passes when
 * the share names it. Enough to see what the pipeline does with an answer; the real rules are
 * tested by the deployment that owns them.
 */
export const shareGateSlot = () => ({
  applyShareGateToActivator: () => {},
  applyShareGateToToolSet: (toolSet: ShareGateToolSet, gate: AgentShareGate) => {
    const granted = grantedIds(gate);
    for (const map of [toolSet.manifestMap, toolSet.executorMap, toolSet.sourceMap]) {
      for (const id of Object.keys(map)) if (!granted.has(id)) delete map[id];
    }
    toolSet.enabledToolIds = toolSet.enabledToolIds.filter((id) => granted.has(id));
    toolSet.activatableToolIds = toolSet.activatableToolIds.filter((id) => granted.has(id));
  },
  filterPluginsByShareGate: (ids: string[], gate: AgentShareGate) =>
    ids.filter((id) => grantedIds(gate).has(id)),
  filterSkillsByShareGate: (ids: string[], { shareConfig }: AgentShareGate) =>
    ids.filter((id) => shareConfig.skillGrants?.includes(id)),
  getShareGrantActivatedPluginIds: () => [],
  getShareGrantedExtensionIds: grantedIds,
  isShareBlockedBuiltinDispatch: () => false,
  shareGateGrantsCloudSandbox: () => false,
});
