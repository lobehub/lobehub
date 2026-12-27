import { formatSelectedSkillsContext, formatSelectedToolsContext } from '@lobechat/context-engine';
import type { UIChatMessage } from '@lobechat/types';

import { parseSelectedSkillsFromEditorData, parseSelectedToolsFromEditorData } from '../commandBus';

type SelectedSkill = Parameters<typeof formatSelectedSkillsContext>[0][number];
type SelectedTool = Parameters<typeof formatSelectedToolsContext>[0][number];

/**
 * The user message content a client-mode send persists: the typed message plus the selected
 * skill/tool context, so the selection survives across turns. Skills and tools already
 * @mentioned in an earlier user message (via its editorData) are not repeated.
 */
export const buildPersistedSelectionContent = ({
  history,
  message,
  selectedSkills,
  selectedTools,
}: {
  history: Pick<UIChatMessage, 'editorData' | 'role'>[];
  message: string;
  selectedSkills: SelectedSkill[];
  selectedTools: SelectedTool[];
}): string => {
  const previouslyMentionedSkills = new Set<string>();
  const previouslyMentionedTools = new Set<string>();

  for (const m of history) {
    if (m.role !== 'user') continue;
    for (const s of parseSelectedSkillsFromEditorData(m.editorData ?? undefined)) {
      previouslyMentionedSkills.add(s.identifier);
    }
    for (const t of parseSelectedToolsFromEditorData(m.editorData ?? undefined)) {
      previouslyMentionedTools.add(t.identifier);
    }
  }
  const dedupedSkills = selectedSkills.filter((s) => !previouslyMentionedSkills.has(s.identifier));
  const dedupedTools = selectedTools.filter((t) => !previouslyMentionedTools.has(t.identifier));

  const skillContext = formatSelectedSkillsContext(dedupedSkills);
  const toolContext = formatSelectedToolsContext(dedupedTools);
  const contextSuffix = [skillContext, toolContext].filter(Boolean).join('\n');
  return contextSuffix ? `${message}\n\n${contextSuffix}` : message;
};
