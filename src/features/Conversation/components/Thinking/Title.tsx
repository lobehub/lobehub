import { Flexbox, Text, textStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { shinyTextStyles } from '@/styles';
import { sx } from '@/styles/sx';

import StatusIndicator from './StatusIndicator';

const styles = stylex.create({
  latestLine: {
    overflow: 'hidden',
    minWidth: '0',
    paddingInlineStart: '8px',
    borderInlineStartWidth: '1px',
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: cssVar.colorBorderSecondary,
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  root: { minWidth: '0' },
  status: { flex: 'none' },
});

interface ThinkingTitleProps {
  duration?: number;
  latestLine?: string;
  showDetail?: boolean;
  thinking?: boolean;
}

const ThinkingTitle = memo<ThinkingTitleProps>(({ showDetail, thinking, duration, latestLine }) => {
  const { t } = useTranslation('components');

  return (
    <Flexbox horizontal align={'center'} className={stylex.props(styles.root).className} gap={6}>
      <StatusIndicator showDetail={showDetail} thinking={thinking} />
      {thinking ? (
        <span {...sx(shinyTextStyles.shinyText, textStyles.shiny, styles.status)}>
          {t('Thinking.thinking')}
        </span>
      ) : (
        <Text type={'secondary'}>
          {!duration
            ? t('Thinking.thoughtWithDuration')
            : t('Thinking.thought', { duration: ((duration || 0) / 1000).toFixed(1) })}
        </Text>
      )}
      {thinking && latestLine && <span {...stylex.props(styles.latestLine)}>{latestLine}</span>}
    </Flexbox>
  );
});

export default ThinkingTitle;
