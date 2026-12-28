'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { formatDictationClock, getDictationTimerState } from './timer';

const styles = stylex.create({
  timer: {
    flex: 'none',
    paddingInline: '4px',
    fontSize: cssVar.fontSizeSM,
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextSecondary,
    whiteSpace: 'nowrap',
  },
  warning: { color: cssVar.colorWarning },
});

interface DictationTimerProps {
  maxDurationMs: number;
  startedAt: number;
}

const DictationTimer = memo<DictationTimerProps>(({ maxDurationMs, startedAt }) => {
  const { t } = useTranslation('chat');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);

  const { elapsedMs, remainingMs, warning } = getDictationTimerState({
    maxDurationMs,
    now,
    startedAt,
  });
  const elapsed = formatDictationClock(elapsedMs);
  const limit = formatDictationClock(maxDurationMs);
  const remaining = formatDictationClock(remainingMs);

  return (
    <span
      {...stylex.props(styles.timer, warning && styles.warning)}
      data-testid="voice-dictation-timer"
      title={t('voiceDictation.timerHint', { limit, remaining })}
    >
      {warning ? t('voiceDictation.remaining', { time: remaining }) : `${elapsed} / ${limit}`}
    </span>
  );
});

DictationTimer.displayName = 'DictationTimer';

export default DictationTimer;
