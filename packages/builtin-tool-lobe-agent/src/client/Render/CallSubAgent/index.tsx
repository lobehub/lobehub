'use client';

import {
  ToolResult,
  ToolResultSection,
  ToolResultText,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Button, Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { AlertTriangle, ListTree } from 'lucide-react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import { portalThreadSelectors, threadSelectors } from '@/store/chat/selectors';

import { stripSubAgentReference } from '../../../subAgentReference';
import type { CallSubAgentParams, CallSubAgentState } from '../../../types';

/**
 * Render for lobe-agent's `callSubAgent` tool.
 *
 * A sub-agent runs in an isolated Thread via the current runtime, so this view
 * shows the instruction sent to it plus its closing summary (the tool result),
 * and exposes a toggle to open / collapse that Thread in the portal. The Thread
 * is located by the `threadId` persisted in tool state; while the run is still
 * starting the lookup can return `undefined`, so the button is hidden rather
 * than rendered as a dead no-op.
 *
 * A run that stopped before finishing is marked with a warning, so its partial
 * summary is not mistaken for a finished result. A background run says it is
 * still running until its answer arrives on the state.
 */
export const CallSubAgentRender = memo<
  BuiltinRenderProps<CallSubAgentParams, CallSubAgentState, string>
>(({ args, content, pluginState }) => {
  const { t } = useTranslation('plugin');
  const { t: tChat } = useTranslation('chat');
  const prompt = args?.instruction?.trim();
  // A background run's tool result is only its start receipt; the answer is
  // kept on the state once it arrives.
  const background = pluginState?.background === true;
  const result = background
    ? (pluginState?.result ?? '').trim()
    : typeof content === 'string'
      ? stripSubAgentReference(content).trim()
      : '';
  const runningInBackground = background && pluginState?.status === 'pending';
  const threadId = pluginState?.threadId;
  const stopped = pluginState?.status === 'error';

  const subagentThread = useChatStore((s) =>
    threadId
      ? (threadSelectors.currentTopicThreads(s) ?? []).find((thread) => thread.id === threadId)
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

  const showResultSection = !!result || !!subagentThread || runningInBackground;

  const resultLabel = stopped ? (
    <Flexbox horizontal align={'center'} gap={4}>
      <Icon color={cssVar.colorWarning} icon={AlertTriangle} />
      {t('builtins.lobe-agent.subAgent.stopped')}
    </Flexbox>
  ) : runningInBackground ? (
    t('builtins.lobe-agent.subAgent.backgroundRunning')
  ) : (
    t('builtins.lobe-claude-code.agent.result')
  );
  const openThread = subagentThread && (
    <Button icon={ListTree} size={'small'} variant={'ghost'} onClick={handleToggleThread}>
      {isOpenInPortal ? tChat('thread.closeSubagentThread') : tChat('thread.openSubagentThread')}
    </Button>
  );

  return (
    <ToolResult>
      {prompt && (
        <ToolResultText label={t('builtins.lobe-claude-code.agent.instruction')}>
          {prompt}
        </ToolResultText>
      )}
      {showResultSection &&
        (result ? (
          <ToolResultText action={openThread} label={resultLabel}>
            {result}
          </ToolResultText>
        ) : (
          <ToolResultSection action={openThread} label={resultLabel}>
            {runningInBackground && t('builtins.lobe-agent.subAgent.backgroundHint')}
          </ToolResultSection>
        ))}
    </ToolResult>
  );
});

CallSubAgentRender.displayName = 'CallSubAgentRender';

export default CallSubAgentRender;
