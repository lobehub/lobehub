import { builtinSkills } from '@lobechat/builtin-skills';
import { LobeHubIdentifier } from '@lobechat/builtin-skills/manifests';
import { alwaysAvailableBuiltinSkillIds } from '@lobechat/mecha/builtinSkillGate';
import type { SkillRuntimeService } from '@lobechat/builtin-tool-skills/executionRuntime';
import { mentionsTopic } from '@lobechat/context-engine';
import {
  type BuiltinToolContext,
  getDisabledPluginIds,
  getLibrarySkillMode,
  type MessageMapScope,
} from '@lobechat/types';

import { filterBuiltinSkills } from '@/helpers/skillFilters';
import { agentSkillService } from '@/services/skill';
import { getAgentStoreState } from '@/store/agent';
import { getChatStoreState } from '@/store/chat';
import { collectSelectedSkillIds } from '@/store/chat/slices/agentRun/actions/entries/commandBus/parseCommands';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { getToolStoreState } from '@/store/tool';

import { installedImplicitBuiltinSkillIds, legacyDisabledBuiltinSkillsForRun } from '../projection';

/** Bind both name lookup and the fallback catalog to the calling agent, not the active tab. */
export const clientSkillCatalog = (ctx: BuiltinToolContext) => {
  const { agentId, subAgentId } = ctx;
  const profileAgentId = subAgentId ?? agentId;
  const profile = profileAgentId ? getAgentStoreState().agentMap[profileAgentId] : undefined;
  const plugins = profile?.plugins;
  // Without the profile its switches are unknown, so nothing is on by default.
  const implicitBuiltins = profile
    ? installedImplicitBuiltinSkillIds(getToolStoreState(), profile.chatConfig)
    : [];
  const messages = agentId
    ? (getChatStoreState().dbMessagesMap[
        messageMapKey({
          agentId,
          documentId: ctx.documentId ?? undefined,
          groupId: ctx.groupId,
          scope: (ctx.scope ?? undefined) as MessageMapScope | undefined,
          subAgentId,
          threadId: ctx.threadId ?? undefined,
          topicId: ctx.topicId,
        })
      ] ?? [])
    : [];
  const userTurns = messages.filter((message) => message.role === 'user');
  const selected = new Set(collectSelectedSkillIds(userTurns));
  if (mentionsTopic(userTurns)) selected.add(LobeHubIdentifier);
  const disabled = new Set([
    ...getDisabledPluginIds(plugins),
    ...legacyDisabledBuiltinSkillsForRun(getToolStoreState(), plugins),
  ]);
  const offered = (id: string) =>
    !disabled.has(id) &&
    (alwaysAvailableBuiltinSkillIds.includes(id) ||
      selected.has(id) ||
      getLibrarySkillMode(plugins, id) !== 'disabled');
  const lookup: Pick<SkillRuntimeService, 'findAll' | 'findById' | 'findByName'> = {
    findAll: async () => {
      const { data } = await agentSkillService.list();
      const skills = data.filter((skill) => offered(skill.identifier));
      return { data: skills, total: skills.length };
    },
    findById: async (id) => {
      const skill = await agentSkillService.getById(id);
      return skill && offered(skill.identifier) ? skill : undefined;
    },
    findByName: async (name) => {
      const skill = await agentSkillService.getByName(name);
      return skill && offered(skill.identifier) ? skill : undefined;
    },
  };

  return {
    builtinSkills: filterBuiltinSkills(builtinSkills).filter(
      (skill) =>
        offered(skill.identifier) ||
        (!disabled.has(skill.identifier) && implicitBuiltins.includes(skill.identifier)),
    ),
    lookup,
  };
};
