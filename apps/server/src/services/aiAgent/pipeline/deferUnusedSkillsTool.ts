import {
  isSkillsIdentifier,
  LegacySkillsIdentifier,
  SkillsIdentifier,
} from '@lobechat/builtin-tool-skills';
import { PLUGIN_SCHEMA_SEPARATOR } from '@lobechat/const';
import type { LobeToolManifest, OperationSkillSet } from '@lobechat/context-engine';
import {
  applySkillsToolDeferral,
  canDeferSkillsTool,
  planSkillsToolDeferral,
} from '@lobechat/mecha';
import type { LobeAgentChatConfig, UIChatMessage } from '@lobechat/types';

import { applyShareGateToActivator } from '@/business/server/agent-share/gate';

import { dropToolFromSet } from '../shareGate/toolSetMutation';
import type { ShareGateToolSet } from '../shareGate/types';

export interface DeferUnusedSkillsToolParams {
  agentChatConfig?: Pick<LobeAgentChatConfig, 'enableAgentMode' | 'toolMode'> | null;
  allMessages: UIChatMessage[];
  evalAllowedTools?: readonly string[];
  exclusivePluginIds?: readonly string[];
  isGoalTurn?: boolean;
  isShareRun?: boolean;
  /** `undefined` when the skill set could not be built, which never defers. */
  operationSkillSet?: OperationSkillSet;
  /**
   * The operation's tool set. `enabledToolIds` is optional because the tools
   * engine is not obliged to report it; a run without it is left untouched.
   */
  toolSet: Omit<ShareGateToolSet, 'enabledToolIds'> & {
    deferredManifestMap?: Record<string, LobeToolManifest>;
    enabledToolIds?: string[];
  };
}

// Eval cases saved before the rename name the tool `lobe-skills`.
const isExplicitlyAllowedByEval = (evalAllowedTools?: readonly string[]): boolean =>
  !!evalAllowedTools?.some((entry) =>
    [SkillsIdentifier, LegacySkillsIdentifier].some(
      (identifier) =>
        entry === identifier || entry.startsWith(`${identifier}${PLUGIN_SCHEMA_SEPARATOR}`),
    ),
  );

/**
 * Start an Agent-mode run without the skill APIs of `builtin-skills` when it has
 * no skill to offer and the conversation never used one.
 *
 * The sandbox shell, `exportFile` and the authoring APIs stay enabled: they do
 * not depend on the run having a skill. Only `activateSkill` / `readReference` /
 * `execScript` leave, and the full manifest moves to `deferredManifestMap` so
 * installing a skill mid-run (`builtin-skill-store`) restores them on the next
 * step. Remote device runs retain file export without the sandbox shell.
 * Share runs cannot install skills, so there the tool is dropped outright.
 *
 * Mutates the tool set in place so `initialContext.payload.tools` and
 * `resolveOperationInitSlots` observe the same narrowed surface.
 */
export const deferUnusedSkillsTool = (params: DeferUnusedSkillsToolParams): boolean => {
  const {
    agentChatConfig,
    allMessages,
    evalAllowedTools,
    exclusivePluginIds,
    isGoalTurn = false,
    isShareRun = false,
    operationSkillSet,
    toolSet,
  } = params;
  const { enabledToolIds } = toolSet;

  if (!enabledToolIds?.includes(SkillsIdentifier)) return false;
  if (isGoalTurn) return false;
  if (exclusivePluginIds?.some(isSkillsIdentifier)) return false;
  if (isExplicitlyAllowedByEval(evalAllowedTools)) return false;
  if (toolSet.activatableToolIds.includes(SkillsIdentifier)) return false;
  if (
    !canDeferSkillsTool({
      chatConfig: agentChatConfig,
      hasSkills: operationSkillSet ? operationSkillSet.skills.length > 0 : undefined,
      messages: allMessages,
    })
  ) {
    return false;
  }

  const gatedToolSet = { ...toolSet, enabledToolIds };

  if (isShareRun) {
    dropToolFromSet(gatedToolSet, SkillsIdentifier);
    applyShareGateToActivator(gatedToolSet);
    return true;
  }

  const deferral = planSkillsToolDeferral(toolSet.manifestMap);
  if (!deferral) return false;

  applySkillsToolDeferral(gatedToolSet, deferral);
  toolSet.deferredManifestMap = gatedToolSet.deferredManifestMap;

  return true;
};
