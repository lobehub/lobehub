import type { LocalSkillAgentId } from '@lobechat/heterogeneous-agents/localSkillAgents';
import { ClaudeCode, Codex, Cursor, GeminiCLI } from '@lobehub/icons';
import { cssVar } from '@lobehub/ui';

import { ICON_SIZE } from '@/const/iconSize';

const ICONS = {
  'claude-code': ClaudeCode.Color,
  'codex': Codex.Color,
  'cursor': Cursor,
  'gemini-cli': GeminiCLI.Color,
} satisfies Record<LocalSkillAgentId, unknown>;

const LocalAgentIcon = ({ id, size = ICON_SIZE.md }: { id: LocalSkillAgentId; size?: number }) => {
  const Icon = ICONS[id];
  // An agent from a newer CLI than this page.
  return Icon ? <Icon size={size} style={{ color: cssVar.colorText, flex: 'none' }} /> : null;
};

LocalAgentIcon.displayName = 'LocalSkillAgentIcon';

export default LocalAgentIcon;
