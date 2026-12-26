import {
  ToolResult,
  ToolResultCode,
  ToolResultImages,
  ToolResultSection,
  ToolResultStatus,
} from '@lobechat/shared-tool-ui/tool-result';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { imagesOf, withoutRenderedImageLinks } from '@/libs/toolResultImages';

import Arguments from '../Arguments';

interface FallbackArgumentRenderProps {
  content: string;
  identifier?: string;
  messageId?: string;
  pluginError?: { message?: string } | null;
  pluginState?: unknown;
  requestArgs?: string;
  toolCallId: string;
}

export const FallbackArgumentRender = memo<FallbackArgumentRenderProps>(
  ({ toolCallId, content, identifier, messageId, pluginError, pluginState, requestArgs }) => {
    const { t } = useTranslation('plugin');

    // Parse and display result content after removing markdown copies of the
    // images this card renders visually.
    const { data, images, language, visibleContent } = useMemo(() => {
      const images = imagesOf(pluginState);
      const visibleContent = withoutRenderedImageLinks(content || '', images);
      try {
        const parsed = JSON.parse(visibleContent || '');
        // If parsed result is a string, return it directly
        if (typeof parsed === 'string') {
          return { data: parsed, images, language: 'plaintext', visibleContent };
        }
        return { data: JSON.stringify(parsed, null, 2), images, language: 'json', visibleContent };
      } catch {
        return { data: visibleContent || '', images, language: 'plaintext', visibleContent };
      }
    }, [content, pluginState]);

    const errorMessage = pluginError?.message?.trim();
    // A failed call usually carries the same sentence as its result, for the model.
    const showResponse = !!visibleContent && visibleContent.trim() !== errorMessage;

    // Default render: why it failed, then arguments and result
    return (
      <ToolResult id={toolCallId}>
        {pluginError && (
          <ToolResultStatus title={t('toolResult.failed')} tone={'error'}>
            {errorMessage}
          </ToolResultStatus>
        )}
        <ToolResultSection flush maxHeight={false}>
          <Arguments arguments={requestArgs} identifier={identifier} messageId={messageId} />
        </ToolResultSection>
        {images.length > 0 && (
          <ToolResultSection maxHeight={false}>
            <ToolResultImages alt={`${identifier || 'tool'} tool result image`} images={images} />
          </ToolResultSection>
        )}
        {showResponse && (
          <ToolResultCode label={t('debug.response')} language={language} maxHeight={300}>
            {data}
          </ToolResultCode>
        )}
      </ToolResult>
    );
  },
);
