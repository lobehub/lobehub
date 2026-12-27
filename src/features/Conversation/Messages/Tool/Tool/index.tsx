import { getBuiltinRender } from '@lobechat/builtin-tools/renders';
import { Accordion, Flexbox, Skeleton } from '@lobehub/ui';
import { type CSSProperties } from 'react';
import { memo, useState } from 'react';

import Actions from '@/features/Conversation/Messages/AssistantGroup/Tool/Actions';
import dynamic from '@/libs/next/dynamic';
import { useDensity } from '@/styles/density';

import { STEP_TRIGGER_STYLES } from '../../../components/stepTriggerStyles';
import { dataSelectors, messageStateSelectors, useConversationStore } from '../../../store';
import Inspectors from '../../AssistantGroup/Tool/Inspector';

const Debug = dynamic(() => import('../../AssistantGroup/Tool/Debug'), {
  loading: () => <Skeleton height={300} width={'100%'} />,
  ssr: false,
});

const Detail = dynamic(() => import('../../AssistantGroup/Tool/Detail'), {
  loading: () => <Skeleton height={120} width={'100%'} />,
  ssr: false,
});

export interface InspectorProps {
  apiName: string;
  arguments?: string;
  disableEditing?: boolean;
  identifier: string;
  index: number;
  messageId: string;
  style?: CSSProperties;
  toolCallId: string;
  type?: string;
}

/**
 * Tool message component - adapts Tool message data to use AssistantGroup/Tool components
 */
const Tool = memo<InspectorProps>(
  ({
    arguments: requestArgs,
    apiName,
    disableEditing,
    messageId,
    toolCallId,
    index,
    identifier,
    type,
  }) => {
    const [showDebug, setShowDebug] = useState(false);
    const [showCustomToolRender, setShowCustomToolRender] = useState(true);
    const [expand, setExpand] = useState(true);
    const { density } = useDensity();

    // Fetch tool message from store
    const toolMessage = useConversationStore(dataSelectors.getDbMessageByToolCallId(toolCallId));

    // Check if tool is still loading
    const loading = useConversationStore(
      messageStateSelectors.isToolCallStreaming(messageId, index),
    );

    // Adapt tool message data to AssistantGroup/Tool format
    const result = toolMessage
      ? {
          content: toolMessage.content,
          contentLength: toolMessage.contentLength,
          error: toolMessage.error,
          id: toolCallId,
          state: toolMessage.pluginState,
        }
      : undefined;

    // Don't render if still loading and no message yet
    if (loading && !toolMessage) return null;

    const hasCustomRender = !!getBuiltinRender(identifier, apiName);
    // The user may not open a private skill.
    const isPrivateSkill =
      result?.state?.contentPrivate === true ||
      result?.state?.activatedSkills?.some((skill: any) => skill?.contentPrivate);

    return (
      <Accordion
        gap={8}
        hideIndicator={isPrivateSkill}
        indicatorPlacement="inline"
        styles={STEP_TRIGGER_STYLES[density]}
        value={expand && !isPrivateSkill ? ['tool'] : []}
        items={[
          {
            action: !disableEditing && !isPrivateSkill && (
              <Actions
                canToggleCustomToolRender={hasCustomRender}
                setShowCustomToolRender={setShowCustomToolRender}
                setShowDebug={setShowDebug}
                showCustomToolRender={showCustomToolRender}
                showDebug={showDebug}
              />
            ),
            children: (
              <Flexbox gap={8} paddingBlock={8}>
                {showDebug && !disableEditing && (
                  <Debug
                    apiName={apiName}
                    identifier={identifier}
                    requestArgs={requestArgs}
                    result={result}
                    toolCallId={toolCallId}
                    toolMessageId={toolMessage?.id}
                    type={type}
                  />
                )}
                <Detail
                  apiName={apiName}
                  arguments={requestArgs}
                  disableEditing={disableEditing}
                  identifier={identifier}
                  messageId={messageId}
                  result={result}
                  showCustomToolRender={showCustomToolRender}
                  toolCallId={toolCallId}
                  // Without this the render has no row to fetch a projected
                  // body back from, and the expanded card stays empty.
                  toolMessageId={toolMessage?.id}
                  type={type}
                />
              </Flexbox>
            ),
            key: 'tool',
            title: (
              <Inspectors
                apiName={apiName}
                identifier={identifier}
                messageId={messageId}
                result={result}
                toolCallId={toolCallId}
              />
            ),
          },
        ]}
        onValueChange={(value) => setExpand(value.length > 0)}
      />
    );
  },
);

Tool.displayName = 'AssistantTool';

export default Tool;
