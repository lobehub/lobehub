'use client';

import {
  TOOL_RESULT_FOLD_MAX_HEIGHT,
  ToolResult,
  ToolResultList,
  ToolResultRow,
  ToolResultText,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { Circle, CircleArrowRight, CircleCheckBig, CircleX } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CodexCollabToolArgs, CodexCollabToolState } from './collabToolUtils';
import { getCollabAgentEntries, getCollabPrompt, getCollabStatusTone } from './collabToolUtils';

const STATUS = {
  error: {
    color: cssVar.colorError,
    icon: CircleX,
    label: 'builtins.codex.collabTool.status.failed',
  },
  muted: {
    color: cssVar.colorTextQuaternary,
    icon: Circle,
    label: 'builtins.codex.collabTool.status.waiting',
  },
  processing: {
    color: cssVar.colorInfo,
    icon: CircleArrowRight,
    label: 'builtins.codex.collabTool.status.running',
  },
  success: {
    color: cssVar.colorSuccess,
    icon: CircleCheckBig,
    label: 'builtins.codex.collabTool.status.completed',
  },
} as const;

const CollabToolRender = memo<
  BuiltinRenderProps<CodexCollabToolArgs, CodexCollabToolState, string>
>(({ args, pluginState }) => {
  const { t } = useTranslation('plugin');
  const prompt = getCollabPrompt(args, pluginState);
  const agents = getCollabAgentEntries(args, pluginState);

  return (
    <ToolResult>
      {prompt && (
        <ToolResultText label={agents.length > 0 && t('builtins.codex.collabTool.instruction')}>
          {prompt}
        </ToolResultText>
      )}
      {agents.length > 0 && (
        <ToolResultList
          label={prompt && t('builtins.codex.collabTool.agents')}
          maxHeight={TOOL_RESULT_FOLD_MAX_HEIGHT}
        >
          {agents.map(({ id, message, status }, index) => {
            const { color, icon, label } = STATUS[getCollabStatusTone(status)];

            return (
              <ToolResultRow
                defaultOpen={agents.length === 1}
                detail={message && <ToolResultText maxHeight={false}>{message}</ToolResultText>}
                icon={<Icon icon={icon} style={{ color }} />}
                key={id}
                meta={t(label)}
                title={t('builtins.codex.collabTool.agentLabel', { index: index + 1 })}
              />
            );
          })}
        </ToolResultList>
      )}
    </ToolResult>
  );
});

CollabToolRender.displayName = 'CodexCollabToolRender';

export default CollabToolRender;
