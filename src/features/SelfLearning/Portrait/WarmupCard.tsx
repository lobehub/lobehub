'use client';

import { Block, Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { DnaIcon, HistoryIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { useHistoryWarmup } from './useHistoryWarmup';
import { DEFAULT_TRIAL_COUNT, shouldUseTrialPrimaryAction } from './warmupSelection';

/** 从左往右填满再淡出、循环 —— 读起来是「在进行」，不会被读成「从右边开始的进度条」。 */
const fill = stylex.keyframes({
  '0%': { width: 0, opacity: 1 },
  '80%': { width: '100%', opacity: 1 },
  '100%': { width: '100%', opacity: 0 },
});

const styles = stylex.create({
  track: {
    'position': 'relative',

    'overflow': 'hidden',

    'width': '160px',
    'height': '6px',
    'borderRadius': '3px',

    'backgroundColor': cssVar.colorFillSecondary,
    'backgroundImage': 'none',

    '::after': {
      content: "''",

      position: 'absolute',
      insetBlock: 0,
      insetInlineStart: 0,

      borderRadius: '3px',

      backgroundColor: cssVar.colorSuccess,
      backgroundImage: 'none',

      animationName: fill,
      animationDuration: '1.8s',
      animationTimingFunction: 'ease-in-out',
      animationIterationCount: 'infinite',
    },
  },
});

interface WarmupCardProps {
  candidateCount?: number;
  /** The directions this warm-up is for; several when the overview has more than one fresh one. */
  domainTitles: string[];
  onOpenPicker?: () => void;
  warmup: ReturnType<typeof useHistoryWarmup>;
}

/**
 * 让它温习历史对话 —— 不是审批流：学到的立刻开始用，卡片只负责让「正在学」可感。
 * 单行布局：左边说明，右边动作 / 进度。后端不报进度，所以条是流动的，数字才是真实的。
 */
const WarmupCard = memo<WarmupCardProps>(
  ({ candidateCount, domainTitles, onOpenPicker, warmup }) => {
    const { t } = useTranslation('selfLearning');
    // A history review reads every bound direction at once, so several fresh directions share
    // one card — name them instead of pretending the review is about only the first.
    const title =
      domainTitles.length > 1
        ? t('warmup.titleMulti', {
            count: domainTitles.length,
            names: domainTitles.join(t('warmup.namesSep')),
          })
        : t('warmup.title', { name: domainTitles[0] ?? '' });

    const useTrialPrimary = shouldUseTrialPrimaryAction(candidateCount);

    return (
      <Block padding={'12px 16px'} variant={'outlined'}>
        <Flexbox horizontal align={'center'} gap={16} justify={'space-between'}>
          <Flexbox gap={2} style={{ minWidth: 0 }}>
            <Flexbox horizontal align={'center'} gap={8}>
              <Icon icon={DnaIcon} />
              <Text weight={600}>{title}</Text>
            </Flexbox>
            <Text fontSize={12.5} type={'secondary'}>
              {warmup.phase === 'idle' &&
                (candidateCount
                  ? t('warmup.idle', { count: candidateCount })
                  : t('warmup.idleNone'))}
              {warmup.phase === 'running' &&
                t('warmup.running', { count: warmup.candidateCount, learned: warmup.learned })}
              {warmup.phase === 'done' && t('warmup.done', { learned: warmup.learned })}
            </Text>
          </Flexbox>

          <Flexbox horizontal align={'center'} gap={8} style={{ flex: 'none' }}>
            {warmup.phase === 'idle' && !!candidateCount && (
              <>
                {onOpenPicker && (useTrialPrimary || candidateCount > 1) && (
                  <Button disabled={warmup.starting} variant={'outline'} onClick={onOpenPicker}>
                    {t('warmup.pickTopics')}
                  </Button>
                )}
                <Button
                  icon={HistoryIcon}
                  loading={warmup.starting}
                  variant={'primary'}
                  onClick={() =>
                    void warmup.start(useTrialPrimary ? { limit: DEFAULT_TRIAL_COUNT } : undefined)
                  }
                >
                  {useTrialPrimary
                    ? t('warmup.startRecent', { count: DEFAULT_TRIAL_COUNT })
                    : t('warmup.start', { count: candidateCount })}
                </Button>
              </>
            )}
            {warmup.phase === 'running' && <div {...stylex.props(styles.track)} />}
            {warmup.phase === 'done' && (
              <Button onClick={warmup.dismiss}>{t('warmup.dismiss')}</Button>
            )}
          </Flexbox>
        </Flexbox>
      </Block>
    );
  },
);

WarmupCard.displayName = 'ExpertiseWarmupCard';

export default WarmupCard;
