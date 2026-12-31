'use client';

import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleCheckIcon, ClockIcon, GaugeIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { motionTokens } from '@/styles/motion.stylex';

import type { QuotaPaceNote as PaceNote } from './quotaPace';
import { splitRunsOutSentence } from './quotaPace';

const fadeUp = stylex.keyframes({ from: { opacity: 0, transform: 'translateY(4px)' } });
const rollIn = stylex.keyframes({ from: { opacity: 0, transform: 'translateY(60%)' } });
const rollOut = stylex.keyframes({ to: { opacity: 0, transform: 'translateY(-60%)' } });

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
  // The forecast swaps once, after the note has faded in: the "lasts until the reset" span rolls
  // out and the real one rolls in. The slot is laid out for the final value from the first frame,
  // so the sentence never re-wraps while it moves.
  roll: {
    position: 'relative',
    display: 'inline-block',
    overflow: 'hidden',
    verticalAlign: 'bottom',
    whiteSpace: 'nowrap',
  },
  rollFrom: {
    position: 'absolute',
    insetBlockStart: 0,
    insetInlineStart: 0,
    display: { 'default': 'inline-block', '@media (prefers-reduced-motion: reduce)': 'none' },
    userSelect: 'none',
    animationName: rollOut,
    animationDuration: '220ms',
    animationDelay: '1080ms',
    animationTimingFunction: 'cubic-bezier(.4,0,1,1)',
    animationFillMode: 'both',
  },
  rollTo: {
    display: 'inline-block',
    animationName: { 'default': rollIn, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: motionTokens.springNoBounceDuration,
    animationDelay: '1140ms',
    animationTimingFunction: motionTokens.springNoBounce,
    animationFillMode: 'both',
  },
});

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
  const { after, before, from, to } = splitRunsOutSentence(
    (duration) =>
      t('heteroAgent.quota.pace.runsOut', {
        duration,
        gap: formatDuration(note.resetsAt - note.runsOutAt) ?? '',
        time: formatClock(note.runsOutAt),
      }),
    {
      from: formatDuration(note.resetsAt - now) ?? '',
      to: formatDuration(note.runsOutAt - now) ?? '',
    },
  );

  return (
    <span>
      {before}
      <span {...stylex.props(styles.roll)}>
        <span aria-hidden {...stylex.props(styles.rollFrom)}>
          {from}
        </span>
        <span {...stylex.props(styles.rollTo)}>{to}</span>
      </span>
      {after}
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
