import { Block, Divider, Flexbox, Highlighter, Image, PreviewGroup, Text } from '@lobehub/ui';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { imagesOf, withoutRenderedImageLinks } from '@/libs/toolResultImages';

import Arguments from '../Arguments';

interface FallbackArgumentRenderProps {
  content: string;
  identifier?: string;
  messageId?: string;
  pluginState?: unknown;
  requestArgs?: string;
  toolCallId: string;
}

export const FallbackArgumentRender = memo<FallbackArgumentRenderProps>(
  ({ toolCallId, content, identifier, messageId, pluginState, requestArgs }) => {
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

    // Default render: show arguments and result
    return (
      <Block id={toolCallId} variant={'outlined'} width={'100%'}>
        <Arguments arguments={requestArgs} identifier={identifier} messageId={messageId} />
        {(visibleContent || images.length > 0) && <Divider style={{ marginBlock: 0 }} />}
        {images.length > 0 && (
          <PreviewGroup>
            <Flexbox gap={8} paddingBlock={8} paddingInline={16}>
              {images.map((image, index) => (
                <Image
                  alt={`${identifier || 'tool'} tool result image`}
                  key={image.url || index}
                  maxHeight={600}
                  objectFit={'contain'}
                  src={image.url}
                  style={{ alignSelf: 'flex-start', maxWidth: '100%' }}
                  variant={'outlined'}
                />
              ))}
            </Flexbox>
          </PreviewGroup>
        )}
        {visibleContent && (
          <>
            <Flexbox paddingBlock={'8px 0'} paddingInline={16}>
              <Text>{t('debug.response')}</Text>
            </Flexbox>
            <Highlighter
              language={language}
              variant={'filled'}
              style={{
                background: 'transparent',
                borderRadius: 0,
                maxHeight: 300,
                overflow: 'auto',
              }}
            >
              {data}
            </Highlighter>
          </>
        )}
      </Block>
    );
  },
);
