import { isDesktop } from '@lobechat/const';
import { type ProjectSkillItem } from '@lobechat/electron-client-ipc';
import type { IEditor, SlashOptions } from '@lobehub/editor';
import { SkillsIcon } from '@lobehub/ui/icons';
import isEqual from 'fast-deep-equal';
import Fuse from 'fuse.js';
import { $getSelection, $isRangeSelection } from 'lexical';
import { ArchiveIcon, MessageSquarePlusIcon, TargetIcon } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { resolveExecutionTarget } from '@/helpers/executionTarget';
import { useIsGatewayModeEnabled } from '@/helpers/gatewayMode';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useEffectiveWorkingDirectory } from '@/hooks/useEffectiveWorkingDirectory';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import {
  agentOwnedSkillActions,
  agentOwnedSkillSelectors,
  useAgentOwnedSkillStore,
} from '@/store/agentOwnedSkill';
import { useChatStore } from '@/store/chat';
import { useToolStore } from '@/store/tool';
import { agentDocumentSkillsSelectors, projectSkillsSelectors } from '@/store/tool/selectors';

import { useAgentId } from '../../hooks/useAgentId';
import { useTopicId } from '../../hooks/useTopicId';
import { useChatInputStore } from '../../store';
import { INSERT_ACTION_TAG_COMMAND, type InsertActionTagPayload } from './command';
import { insertGoalTag } from './goalTag';
import { type ActionTagData, BUILTIN_COMMANDS, GOAL_COMMAND_TYPE } from './types';
import { useInstalledSkillsAndTools } from './useInstalledSkillsAndTools';

/** One of the agent's own skills, from the registry or a legacy document bundle. */
interface AgentSkillChoice {
  description?: string;
  /** `agent-skills:<name>`, what the composer chip and the runtime resolve. */
  identifier: string;
  label: string;
}

type SlashItem = NonNullable<SlashOptions['items'] extends (infer U)[] ? U : never>;

interface SlashMenuOption {
  icon?: any;
  key: string;
  label: string;
  metadata?: Record<string, any>;
  onSelect?: (editor: IEditor, matchingString: string) => void;
}

const COMMAND_ICONS: Record<string, any> = {
  compact: ArchiveIcon,
  newTopic: MessageSquarePlusIcon,
};

export const useSlashActionItems = (): SlashOptions['items'] => {
  const { t } = useTranslation('editor');
  const editorInstance = useChatInputStore((s) => s.editor);
  const activeTopicId = useChatStore((s) => s.activeTopicId);

  // Resolve the active working directory so we can surface filesystem skills.
  // Topic-level override takes precedence over the agent's configured cwd.
  // Both homogeneous and heterogeneous runtimes accept filesystem skills now
  // (see commit dd4a4e7595), so we no longer gate on the hetero provider.
  const agentId = useAgentId();
  // Unified cwd: topic > agent's per-device choice > device default > home.
  // This is what makes project skills load even when only a device default is
  // set (and for local-device runs), not just an explicit agent/topic pick.
  // Scoped to this composer's topic (see `useTopicId`), not the global one.
  const topicId = useTopicId();
  const workingDirectory = useEffectiveWorkingDirectory(agentId, { topicId });

  // Device-bound (remote) runs scan filesystem skills on that device over the
  // `device.listProjectSkills` RPC; the local desktop reads over Electron IPC.
  // Mirror the WorkingSidebar exactly: resolve the EFFECTIVE target first, then
  // treat it as remote only when it lands on `device` with a bound device. The
  // effective target matters because a hetero agent saved as desktop "This
  // device" (`local` + boundDeviceId) coerces to `device` when opened on web —
  // reading the raw stored target would miss that and leave the menu empty even
  // though the sidebar lists the skills. The config is the same effective one
  // the working directory above resolved against (member override + this
  // topic's device binding), so the path is read on the machine it lives on.
  const { agencyConfig, workspaceScoped } = useEffectiveAgencyConfig(agentId, { topicId });
  const isHetero = useAgentStore((s) =>
    agentId ? agentByIdSelectors.isAgentHeterogeneousById(agentId)(s) : false,
  );
  const deviceRoutingAvailable = useIsGatewayModeEnabled(agentId);
  const effectiveTarget = resolveExecutionTarget(agencyConfig, {
    clientExecutionAvailable: isDesktop,
    deviceRoutingAvailable,
    isHetero,
    workspaceScoped,
  });
  const isDeviceMode = effectiveTarget === 'device' && !!agencyConfig?.boundDeviceId;
  const remoteDeviceId = isDeviceMode ? agencyConfig.boundDeviceId : undefined;

  // Local desktop reads over IPC; a bound device reads over RPC. Either path
  // makes filesystem skills reachable even when this client isn't the desktop app
  // (previously gated on `isDesktop` alone, so remote/web runs got nothing).
  const projectSkillsEnabled = (isDesktop || !!remoteDeviceId) && !!workingDirectory;
  const projectSkillsDirectory = projectSkillsEnabled ? workingDirectory : undefined;
  useToolStore((s) => s.useFetchProjectSkills)(projectSkillsDirectory, remoteDeviceId);
  const projectSkills = useToolStore(
    (s) =>
      projectSkillsSelectors.getProjectSkills(projectSkillsDirectory, remoteDeviceId)(s)?.skills,
  );

  // Agent-document skill bundles (the "Agent skills" group in the working
  // sidebar). The registry is a per-agent replica, so a switch paints the
  // cached bundles at once.
  useToolStore((s) => s.useFetchAgentDocumentSkills)(agentId);
  const agentDocumentSkills = useToolStore(
    agentDocumentSkillsSelectors.getAgentDocumentSkills(agentId),
    isEqual,
  );

  // The agent's own registry skills (what Agent Signal, the skills tool and
  // "Convert to skill" create now). Same per-agent replica as the sidebar's
  // skills tab, so both show the same list.
  agentOwnedSkillActions.useFetchSkillList(agentId);
  const agentOwnedSkills = useAgentOwnedSkillStore(
    agentOwnedSkillSelectors.getSkillList(agentId),
    isEqual,
  );

  // One entry per `agent-skills:<name>` identifier: a registry skill shadows a
  // legacy document skill of the same name, as it does at runtime.
  const agentSkills = useMemo<AgentSkillChoice[]>(() => {
    const owned: AgentSkillChoice[] = (agentOwnedSkills ?? []).map((skill) => ({
      description: skill.description || undefined,
      identifier: skill.identifier,
      label: skill.name,
    }));
    const ownedIdentifiers = new Set(owned.map((skill) => skill.identifier));
    const legacy: AgentSkillChoice[] = agentDocumentSkills
      .filter((skill) => !ownedIdentifiers.has(skill.identifier))
      .map((skill) => ({
        description: skill.description ?? undefined,
        identifier: skill.identifier,
        label: skill.title || skill.name,
      }));
    return [...owned, ...legacy];
  }, [agentOwnedSkills, agentDocumentSkills]);

  // Installed skills shared with the @ mention menu (builtin / lobehub / market / user agent skills).
  // Tools intentionally stay out of slash — they remain @-mention only.
  const installedSkillsAndTools = useInstalledSkillsAndTools();
  const installedSkills = useMemo(
    () => installedSkillsAndTools.filter((item) => item.category === 'skill'),
    [installedSkillsAndTools],
  );

  return useCallback(
    async (
      search: { leadOffset: number; matchingString: string; replaceableString: string } | null,
    ) => {
      const allItems: SlashItem[] = [];

      const makeCommandItem = (action: ActionTagData): SlashMenuOption => ({
        icon: COMMAND_ICONS[action.type],
        key: `action-${action.type}`,
        label: t(`slash.${action.type}` as any),
        metadata: {
          category: action.category,
          description: t(`slash.${action.type}.desc` as any, { defaultValue: '' }),
          type: action.type,
        },
        onSelect: (editor: IEditor) => {
          const payload: InsertActionTagPayload = {
            category: action.category,
            label: t(`slash.${action.type}` as any) as string,
            type: action.type,
          };
          editor.dispatchCommand(INSERT_ACTION_TAG_COMMAND, payload);
        },
      });

      const makeProjectSkillItem = (skill: ProjectSkillItem): SlashMenuOption => ({
        // Slash is already implied by the trigger + tag color, so we render the
        // bare skill name here. The markdown writer adds the `/` back on send.
        icon: SkillsIcon,
        key: `project-skill-${skill.name}`,
        label: skill.name,
        metadata: {
          category: 'projectSkill',
          description: skill.description,
          type: skill.name,
        },
        onSelect: (editor: IEditor) => {
          const payload: InsertActionTagPayload = {
            category: 'projectSkill',
            label: skill.name,
            type: skill.name,
          };
          editor.dispatchCommand(INSERT_ACTION_TAG_COMMAND, payload);
        },
      });

      const makeSkillItem = (skill: ActionTagData): SlashMenuOption => ({
        icon: SkillsIcon,
        key: `skill-${skill.type}`,
        label: skill.label,
        metadata: { category: 'skill', description: skill.description, type: skill.type },
        onSelect: (editor: IEditor) => {
          const payload: InsertActionTagPayload = {
            category: 'skill',
            label: skill.label,
            type: skill.type,
          };
          editor.dispatchCommand(INSERT_ACTION_TAG_COMMAND, payload);
        },
      });

      const makeAgentSkillItem = (skill: AgentSkillChoice): SlashMenuOption => ({
        icon: SkillsIcon,
        // Identifier already carries the `agent-skills:` prefix, which keeps it
        // unique against project / builtin skills.
        key: `agent-skill-${skill.identifier}`,
        label: skill.label,
        metadata: {
          category: 'agentSkill',
          description: skill.description,
          type: skill.identifier,
        },
        onSelect: (editor: IEditor) => {
          const payload: InsertActionTagPayload = {
            category: 'agentSkill',
            label: skill.label,
            type: skill.identifier,
          };
          editor.dispatchCommand(INSERT_ACTION_TAG_COMMAND, payload);
        },
      });

      // Trigger position:
      //   - line-start  → commands + installed skills + project skills
      //   - mid-line w/ preceding whitespace → installed skills + project skills only (no commands)
      //   - otherwise (e.g. inside http://, a/b) → menu suppressed
      let isAtLineStart = search === null;
      let isMidLineAfterWhitespace = false;
      if (!isAtLineStart && editorInstance) {
        const lexicalEditor = editorInstance.getLexicalEditor();
        if (lexicalEditor) {
          lexicalEditor.getEditorState().read(() => {
            const selection = $getSelection();
            if (!$isRangeSelection(selection)) return;
            const node = selection.anchor.getNode();
            const topElement = node.getTopLevelElement();
            if (!topElement) return;

            const paragraphText = topElement.getTextContent();
            const triggerAndSearch = '/' + (search?.matchingString || '');

            if (paragraphText === triggerAndSearch) {
              isAtLineStart = true;
              return;
            }

            const triggerIndex = paragraphText.lastIndexOf(triggerAndSearch);
            if (triggerIndex === 0) {
              isAtLineStart = true;
            } else if (triggerIndex > 0 && /\s/.test(paragraphText[triggerIndex - 1])) {
              isMidLineAfterWhitespace = true;
            }
          });
        }
      }

      if (!isAtLineStart && !isMidLineAfterWhitespace) return [];

      // Built-in commands — line-start only
      if (isAtLineStart) {
        allItems.push({
          icon: TargetIcon,
          key: GOAL_COMMAND_TYPE,
          label: t('slash.goal' as any),
          metadata: {
            category: 'command',
            description: t('slash.goal.desc' as any, { defaultValue: '' }),
            type: GOAL_COMMAND_TYPE,
          },
          // Unlike the other commands this one is not inserted at the caret —
          // the chip has to lead the message. See `insertGoalTag`.
          onSelect: (editor: IEditor) => insertGoalTag(editor, t('slash.goal' as any) as string),
        } as SlashItem);
        for (const action of BUILTIN_COMMANDS) {
          if (action.type === 'newTopic' && !activeTopicId) continue;
          allItems.push(makeCommandItem(action) as SlashItem);
        }
      }

      // Installed skills — shown in both positions
      for (const skill of installedSkills) {
        allItems.push(makeSkillItem(skill) as SlashItem);
      }

      // The agent's own skills — registry skills and legacy document bundles,
      // resolved server-side via the `agent-skills:<name>` identifier prefix.
      for (const skill of agentSkills) {
        allItems.push(makeAgentSkillItem(skill) as SlashItem);
      }

      // Filesystem skills from the project and execution device. Both
      // homogeneous and heterogeneous runtimes resolve them — the homogeneous
      // runtime treats them as additional `<available_skills>` entries.
      if (projectSkills && projectSkills.length > 0) {
        for (const skill of projectSkills) {
          allItems.push(makeProjectSkillItem(skill) as SlashItem);
        }
      }

      // Fuzzy filtering
      if (search?.matchingString && search.matchingString.length > 0) {
        const fuse = new Fuse(allItems, {
          keys: ['key', 'label', 'metadata.description'],
          threshold: 0.4,
        });
        return fuse.search(search.matchingString).map((r) => r.item);
      }

      return allItems;
    },
    [t, editorInstance, activeTopicId, projectSkills, installedSkills, agentSkills],
  );
};
