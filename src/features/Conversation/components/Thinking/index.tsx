import {
  Accordion,
  Button,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the rendered Markdown article content takes no className
  createStaticStyles,
  Flexbox,
  ScrollArea,
  Skeleton,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import MarkdownMessage from '@/features/Conversation/Markdown';
import { useAutoScroll } from '@/hooks/useAutoScroll';
import { useDensity } from '@/styles/density';
import { sx } from '@/styles/sx';
import { type ChatCitationItem } from '@/types/index';

import { STEP_TRIGGER_STYLES } from '../stepTriggerStyles';
import { getLatestReasoningLine } from './latestLine';
import Title from './Title';

const styles = stylex.create({
  contentScroll: {
    maxHeight: 'min(40vh, 320px)',
    paddingBlockEnd: '8px',
    paddingInline: '8px',
    color: cssVar.colorTextDescription,
  },
  scrollRoot: {
    borderRadius: 0,
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
});

const fallback = createStaticStyles(({ css, cssVar }) => ({
  contentScroll: css`
    article * {
      color: ${cssVar.colorTextDescription};
    }
  `,
}));

interface ThinkingProps {
  citations?: ChatCitationItem[];
  content?: string | ReactNode;
  duration?: number;
  error?: boolean;
  loading?: boolean;
  onOpenChange?: (open: boolean) => void;
  onRetry?: () => void;
  showLatestLine?: boolean;
  style?: CSSProperties;
  thinking?: boolean;
  thinkingAnimated?: boolean;
}

const Thinking = memo<ThinkingProps>((props) => {
  const {
    content,
    duration,
    error,
    loading,
    onOpenChange,
    onRetry,
    showLatestLine,
    thinking,
    citations,
    thinkingAnimated,
  } = props;
  const { t } = useTranslation('common');
  const [showDetail, setShowDetail] = useState(false);
  const { density } = useDensity();

  const { ref, handleScroll } = useAutoScroll<HTMLDivElement>({
    deps: [content, showDetail],
    enabled: thinking && showDetail,
    threshold: 120,
  });

  const latestLine = useMemo(
    () =>
      showLatestLine && thinking && typeof content === 'string'
        ? getLatestReasoningLine(content)
        : '',
    [content, showLatestLine, thinking],
  );

  return (
    <Accordion
      gap={8}
      indicatorPlacement="inline"
      styles={STEP_TRIGGER_STYLES[density]}
      value={showDetail ? ['thinking'] : []}
      items={[
        {
          children: (
            <ScrollArea
              disableContentFit
              scrollFade
              className={stylex.props(styles.scrollRoot).className}
              viewportProps={{
                className: sx(styles.contentScroll, fallback.contentScroll).className,
                ref: ref as RefObject<HTMLDivElement>,
                onScroll: handleScroll,
              }}
            >
              {loading && !content ? (
                <Skeleton height={48} width={'100%'} />
              ) : error && !content && onRetry ? (
                <Flexbox horizontal align={'center'} gap={4} paddingBlock={4}>
                  <Text type={'secondary'}>{t('reasoningLoadFailed')}</Text>
                  <Button size={'small'} variant={'link'} onClick={onRetry}>
                    {t('retry')}
                  </Button>
                </Flexbox>
              ) : typeof content === 'string' ? (
                <MarkdownMessage
                  animated={thinkingAnimated}
                  citations={citations}
                  variant={'chat'}
                  style={{
                    overflow: 'unset',
                  }}
                >
                  {content}
                </MarkdownMessage>
              ) : (
                content
              )}
            </ScrollArea>
          ),
          key: 'thinking',
          title: (
            <Title
              duration={duration}
              latestLine={latestLine}
              showDetail={showDetail}
              thinking={thinking}
            />
          ),
        },
      ]}
      onValueChange={(keys) => {
        const open = keys.length > 0;
        setShowDetail(open);
        onOpenChange?.(open);
      }}
    />
  );
});

export default Thinking;
