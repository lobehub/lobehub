'use client';

import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleCheckIcon, ClockIcon, GaugeIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { QuotaPaceNote as PaceNote } from './quotaPace';

const fadeUp = stylex.keyframes({ from: { opacity: 0, transform: 'translateY(4px)' } });

const styles = stylex.create({
  icon: { flex: 'none', marginBlockStart: '2px' },
  iconLasts: { color: cssVar.colorSuccess },
  iconMuted: { color: cssVar.colorTextTertiary },
  iconWarning: { color: cssVar.colorWarningText },
  note: {
    display: 'flex',
    gap: '6px',
    alignItems: 'flex-start',
    paddingBlock: '8px',
    paddingInline: '10px',
    borderRadius: cssVar.borderRadius,
    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorText,
    animationName: { 'default': fadeUp, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '240ms',
    animationDelay: '1000ms',
    animationTimingFunction: 'cubic-bezier(.2,.8,.2,1)',
    animationFillMode: 'both',
  },
  noteExhausted: { backgroundColor: cssVar.colorFillTertiary, backgroundImage: 'none' },
  noteLasts: { paddingBlock: 0, paddingInline: 0, color: cssVar.colorTextSecondary },
  noteWarning: { backgroundColor: cssVar.colorWarningBg, backgroundImage: 'none' },
});

const COUNTDOWN_DELAY_MS = 1080;
const COUNTDOWN_MS = 700;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * 0 → 1 once per mount (the panel remounts its rows each time it opens), shortly after it: the forecast counts down from "lasts until
 * the reset" to when it actually runs out, so the number reads as a result.
 */
const useSettleProgress = () => {
  const [progress, setProgress] = useState(() => (prefersReducedMotion() ? 1 : 0));

  useEffect(() => {
    if (prefersReducedMotion()) return;
    let frame = 0;
    const startAt = performance.now() + COUNTDOWN_DELAY_MS;
    const step = (time: number) => {
      const linear = Math.min(1, Math.max(0, (time - startAt) / COUNTDOWN_MS));
      setProgress(1 - (1 - linear) ** 3);
      if (linear < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, []);

  return progress;
};

interface QuotaPaceNoteProps {
  formatClock: (ms: number) => string;
  formatDuration: (ms: number) => string | undefined;
  note: PaceNote;
  now: number;
}

const RunsOutText = ({
  formatClock,
  formatDuration,
  note,
  now,
}: QuotaPaceNoteProps & { note: Extract<PaceNote, { kind: 'runsOut' }> }) => {
  const { t } = useTranslation('chat');
  const progress = useSettleProgress();
  const target = note.runsOutAt - now;
  const shown = note.resetsAt - now + (target - (note.resetsAt - now)) * progress;

  return (
    <span>
      {t('heteroAgent.quota.pace.runsOut', {
        duration: formatDuration(shown) ?? '',
        gap: formatDuration(note.resetsAt - note.runsOutAt) ?? '',
        time: formatClock(note.runsOutAt),
      })}
    </span>
  );
};

/** The one pace line in the panel, under the window it is about. */
const QuotaPaceNote = (props: QuotaPaceNoteProps) => {
  const { t } = useTranslation('chat');
  const { formatClock, formatDuration, note, now } = props;

  switch (note.kind) {
    case 'runsOut': {
      return (
        <div {...stylex.props(styles.note, styles.noteWarning)}>
          <Icon icon={GaugeIcon} {...stylex.props(styles.icon, styles.iconWarning)} />
          <RunsOutText {...props} note={note} />
        </div>
      );
    }
    case 'exhausted': {
      return (
        <div {...stylex.props(styles.note, styles.noteExhausted)}>
          <Icon icon={ClockIcon} {...stylex.props(styles.icon, styles.iconMuted)} />
          <span>
            {t('heteroAgent.quota.pace.exhausted', {
              duration: formatDuration(note.resetsAt - now) ?? '',
              time: formatClock(note.resetsAt),
            })}
          </span>
        </div>
      );
    }
    case 'lasts': {
      return (
        <div {...stylex.props(styles.note, styles.noteLasts)}>
          <Icon icon={CircleCheckIcon} {...stylex.props(styles.icon, styles.iconLasts)} />
          <span>{t('heteroAgent.quota.pace.lasts', { time: formatClock(note.resetsAt) })}</span>
        </div>
      );
    }
  }
};

export default QuotaPaceNote;
