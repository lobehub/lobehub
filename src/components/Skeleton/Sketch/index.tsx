'use client';

import * as stylex from '@stylexjs/stylex';
import type { CSSProperties, ReactNode } from 'react';
import { useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { sx } from '@/styles/sx';

import { useDelayedVisible } from '../Delayed';
import { retainSkeleton } from '../skeletonHandover';
import { sketchShift } from './clock';
import { sketchStyles } from './styles';

const styles = stylex.create({
  frame: {
    boxSizing: 'border-box',
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    minWidth: 0,
    overflow: 'hidden',
    pointerEvents: 'none',
    width: '100%',
  },
  part: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
  },
});

interface SketchProps {
  children: ReactNode | ((shift: number) => ReactNode);
  style?: CSSProperties;
}

const shiftStyle = (shift: number) => ({ '--sketch-shift': `${-shift}ms` }) as CSSProperties;

/** For a drawing outside `Sketch`: the style that keeps its light in step with the one before. */
export const useSketchShift = () => {
  const [shift] = useState(() => sketchShift());
  useLayoutEffect(() => retainSkeleton(), []);
  return shiftStyle(shift);
};

const Frame = ({ children, style }: SketchProps) => {
  const { t } = useTranslation('common');
  // Set once: moving the delay of a running animation would make it jump.
  const [shift] = useState(() => sketchShift());

  return (
    <div
      aria-busy
      aria-label={t('loading')}
      role={'status'}
      {...sx(styles.frame, { ...shiftStyle(shift), ...style })}
    >
      {typeof children === 'function' ? children(shift) : children}
    </div>
  );
};

/**
 * The frame of a content-shaped skeleton: a line drawing of what is about to open, with light
 * travelling through its parts. Shows nothing for the first 200ms, and picks up where the
 * previous skeleton left off.
 */
const Sketch = (props: SketchProps) => (useDelayedVisible() ? <Frame {...props} /> : null);

interface SketchPartProps {
  children: ReactNode;
  gap?: number | string;
  /** Its turn in the light, counted in reading order. */
  step: number;
  style?: CSSProperties;
}

/** Blocks that light up together: a paragraph, a card, a row. */
export const SketchPart = ({ children, gap = 12, step, style }: SketchPartProps) => (
  <div {...sx(styles.part, sketchStyles.glow(step), { gap, ...style })}>{children}</div>
);

interface SketchBlockProps {
  height: number | string;
  radius?: number | string;
  style?: CSSProperties;
  width?: number | string;
}

export const SketchBlock = ({ height, radius, style, width = '100%' }: SketchBlockProps) => (
  <div
    {...sx(sketchStyles.block, {
      borderRadius: radius ?? (typeof height === 'number' ? Math.min(height / 2, 6) : 6),
      height,
      width,
      ...style,
    })}
  />
);

export default Sketch;
