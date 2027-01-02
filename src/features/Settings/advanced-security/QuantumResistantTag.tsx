import { Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { AtomIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const STILL = '@media (prefers-reduced-motion: reduce)';

const turn = stylex.keyframes({
  from: { transform: 'rotate(0deg)' },
  to: { transform: 'rotate(360deg)' },
});

// The bright band crosses in the first third, then the tag rests.
const glint = stylex.keyframes({
  '0%': { transform: 'translateX(-100%)' },
  '35%': { transform: 'translateX(100%)' },
  '100%': { transform: 'translateX(100%)' },
});

const styles = stylex.create({
  shell: {
    position: 'relative',
    overflow: 'hidden',
    display: 'inline-flex',
    flex: 'none',
    padding: '1px',
    borderRadius: '6px',
    boxShadow: `0 0 10px color-mix(in srgb, ${cssVar.geekblue} 35%, transparent)`,
  },
  // A turning disc behind the face; only the 1px around the face shows it.
  beam: {
    position: 'absolute',
    insetBlockStart: '50%',
    insetInlineStart: '50%',
    width: '200px',
    height: '200px',
    marginBlockStart: '-100px',
    marginInlineStart: '-100px',
    backgroundImage: `conic-gradient(${cssVar.cyan}, ${cssVar.geekblue}, ${cssVar.magenta}, ${cssVar.gold}, ${cssVar.cyan})`,
    animationName: { default: turn, [STILL]: 'none' },
    animationDuration: '4s',
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
  face: {
    position: 'relative',
    overflow: 'hidden',
    display: 'inline-flex',
    gap: '4px',
    alignItems: 'center',
    height: '20px',
    paddingInline: '8px',
    borderRadius: '5px',
    fontSize: '12px',
    fontWeight: 500,
    color: cssVar.colorText,
    whiteSpace: 'nowrap',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: `linear-gradient(90deg, color-mix(in srgb, ${cssVar.cyan} 18%, transparent), color-mix(in srgb, ${cssVar.geekblue} 18%, transparent), color-mix(in srgb, ${cssVar.magenta} 18%, transparent))`,
  },
  glint: {
    position: 'absolute',
    inset: 0,
    backgroundImage: `linear-gradient(105deg, transparent 35%, color-mix(in srgb, ${cssVar.cyan} 45%, transparent) 50%, transparent 65%)`,
    transform: 'translateX(-100%)',
    animationName: { default: glint, [STILL]: 'none' },
    animationDuration: '4s',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
  },
  atom: {
    display: 'inline-flex',
    color: `color-mix(in srgb, ${cssVar.geekblue} 70%, ${cssVar.colorText})`,
    animationName: { default: turn, [STILL]: 'none' },
    animationDuration: '8s',
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
  // In a list the tags stay still until the pointer is on one, or they all compete.
  onHover: {
    animationPlayState: { default: 'paused', [stylex.when.ancestor(':hover')]: 'running' },
  },
});

interface QuantumResistantTagProps {
  /** Move all the time, for the one tag the page is about. Without it, only under the pointer. */
  animated?: boolean;
}

/** For a key that signs with ML-DSA. It says nothing about encryption: these keys only sign. */
const QuantumResistantTag = ({ animated = false }: QuantumResistantTagProps) => {
  const { t } = useTranslation('setting');
  const motion = !animated && styles.onHover;
  return (
    <Tooltip title={t('deviceSecurity.quantumResistant.desc')}>
      <span {...stylex.props(styles.shell, stylex.defaultMarker())}>
        <span aria-hidden {...stylex.props(styles.beam, motion)} />
        <span {...stylex.props(styles.face)}>
          <span aria-hidden {...stylex.props(styles.glint, motion)} />
          <span aria-hidden {...stylex.props(styles.atom, motion)}>
            <AtomIcon size="1em" />
          </span>
          {t('deviceSecurity.quantumResistant.title')}
        </span>
      </span>
    </Tooltip>
  );
};

export default QuantumResistantTag;
