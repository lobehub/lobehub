'use client';

import {
  ToolResult,
  ToolResultSection,
  ToolResultText,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Button } from '@lobehub/ui';
import { ListTree } from 'lucide-react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import { portalThreadSelectors, threadSelectors } from '@/store/chat/selectors';

import type { AgentArgs } from '../../../types';

/**
 * Render for CC's `Agent` (subagent-spawn) tool.
 *
 * The Inspector row already shows `[icon] subagent_type [chip: description]`,
 * so this view skips the header and goes straight to the two blocks the
 * Inspector can't fit: the full `prompt` and the subagent's closing summary
 * (`content`) — both as Markdown because CC routinely passes multi-paragraph
 * or code-fenced prompts and the summary is prose. Each section is labelled
 * since the two are otherwise indistinguishable once the subagent's reply
 * happens to use the same tone as the prompt.
 *
 * Each subagent spawn also persists as a Thread linked by
 * `metadata.sourceToolCallId = toolCallId`; when that Thread exists, the
 * result-label row exposes a toggle to open / collapse it in the portal
 * (clicking again while already open closes it rather than acting as a
 * dead-end disabled state). The executor creates the Thread lazily on the
 * first subagent event, so the lookup can briefly return `undefined` — the
 * button is hidden in that window instead of faked into a no-op.
 */
const Agent = memo<BuiltinRenderProps<AgentArgs, unknown, string>>(
  ({ args, content, toolCallId }) => {
    const { t } = useTranslation('plugin');
    const { t: tChat } = useTranslation('chat');
    const prompt = args?.prompt?.trim();
    const result = typeof content === 'string' ? content.trim() : '';

    const subagentThread = useChatStore((s) =>
      toolCallId
        ? (threadSelectors.currentTopicThreads(s) ?? []).find(
            (thread) => thread.metadata?.sourceToolCallId === toolCallId,
          )
        : undefined,
    );
    const openThreadInPortal = useChatStore((s) => s.openThreadInPortal);
    const closeThreadPortal = useChatStore((s) => s.closeThreadPortal);
    const portalThreadId = useChatStore(portalThreadSelectors.portalThreadId);
    const isOpenInPortal = !!subagentThread && portalThreadId === subagentThread.id;

    const handleToggleThread = useCallback(() => {
      if (!subagentThread) return;
      if (isOpenInPortal) {
        closeThreadPortal();
      } else {
        openThreadInPortal(subagentThread.id, subagentThread.sourceMessageId);
      }
    }, [subagentThread, isOpenInPortal, openThreadInPortal, closeThreadPortal]);

    if (!prompt && !result && !subagentThread) return null;

    const openThread = subagentThread && (
      <Button icon={ListTree} size={'small'} variant={'ghost'} onClick={handleToggleThread}>
        {isOpenInPortal ? tChat('thread.closeSubagentThread') : tChat('thread.openSubagentThread')}
      </Button>
    );
    const resultLabel = t('builtins.lobe-claude-code.agent.result');

    return (
      <ToolResult>
        {prompt && (
          <ToolResultText label={t('builtins.lobe-claude-code.agent.instruction')}>
            {prompt}
          </ToolResultText>
        )}
        {result ? (
          <ToolResultText action={openThread} label={resultLabel} maxHeight={320}>
            {result}
          </ToolResultText>
        ) : (
          openThread && <ToolResultSection action={openThread} label={resultLabel} />
        )}
      </ToolResult>
    );
  },
);

Agent.displayName = 'ClaudeCodeAgent';

export default Agent;
