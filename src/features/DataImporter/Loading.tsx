'use client';

import { Center } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

const size = 28;

const loading = stylex.keyframes({
  '12.5%': {
    boxShadow:
      `${size}px -${size}px 0 0, ` +
      `${size * 2}px -${size}px 0 0, ` +
      `${size * 3}px -${size}px 0 5px, ` +
      `${size}px 0 0 5px, ` +
      `${size * 2}px 0 0 0, ` +
      `${size * 3}px 0 0 5px, ` +
      `${size}px ${size}px 0 0, ` +
      `${size * 2}px ${size}px 0 0, ` +
      `${size * 3}px ${size}px 0 0`,
  },
  '25%': {
    boxShadow:
      `${size}px -${size}px 0 5px, ` +
      `${size * 2}px -${size}px 0 0, ` +
      `${size * 3}px -${size}px 0 5px, ` +
      `${size}px 0 0 0, ` +
      `${size * 2}px 0 0 0, ` +
      `${size * 3}px 0 0 0, ` +
      `${size}px ${size}px 0 0, ` +
      `${size * 2}px ${size}px 0 5px, ` +
      `${size * 3}px ${size}px 0 0`,
  },
  '50%': {
    boxShadow:
      `${size}px -${size}px 0 5px, ` +
      `${size * 2}px -${size}px 0 5px, ` +
      `${size * 3}px -${size}px 0 0, ` +
      `${size}px 0 0 0, ` +
      `${size * 2}px 0 0 0, ` +
      `${size * 3}px 0 0 0, ` +
      `${size}px ${size}px 0 0, ` +
      `${size * 2}px ${size}px 0 0, ` +
      `${size * 3}px ${size}px 0 5px`,
  },
  '62.5%': {
    boxShadow:
      `${size}px -${size}px 0 0, ` +
      `${size * 2}px -${size}px 0 0, ` +
      `${size * 3}px -${size}px 0 0, ` +
      `${size}px 0 0 5px, ` +
      `${size * 2}px 0 0 0, ` +
      `${size * 3}px 0 0 0, ` +
      `${size}px ${size}px 0 0, ` +
      `${size * 2}px ${size}px 0 5px, ` +
      `${size * 3}px ${size}px 0 5px`,
  },
  '75%': {
    boxShadow:
      `${size}px -${size}px 0 0, ` +
      `${size * 2}px -${size}px 0 5px, ` +
      `${size * 3}px -${size}px 0 0, ` +
      `${size}px 0 0 0, ` +
      `${size * 2}px 0 0 0, ` +
      `${size * 3}px 0 0 5px, ` +
      `${size}px ${size}px 0 0, ` +
      `${size * 2}px ${size}px 0 0, ` +
      `${size * 3}px ${size}px 0 5px`,
  },
  '87.5%': {
    boxShadow:
      `${size}px -${size}px 0 0, ` +
      `${size * 2}px -${size}px 0 5px, ` +
      `${size * 3}px -${size}px 0 0, ` +
      `${size}px 0 0 0, ` +
      `${size * 2}px 0 0 5px, ` +
      `${size * 3}px 0 0 0, ` +
      `${size}px ${size}px 0 5px, ` +
      `${size * 2}px ${size}px 0 0, ` +
      `${size * 3}px ${size}px 0 0`,
  },
});

const styles = stylex.create({
  loader: {
    transform: `translateX(-${size * 2}px)`,
    aspectRatio: 1,
    width: '6px',
    borderRadius: '50%',
    color: cssVar.colorPrimary,
    boxShadow: `${size}px -${size}px 0 0, ${size * 2}px -${size}px 0 0, ${size * 3}px -${size}px 0 0, ${size}px 0 0 5px, ${size * 2}px 0 0 5px, ${size * 3}px 0 0 5px, ${size}px ${size}px 0 0, ${size * 2}px ${size}px 0 0, ${size * 3}px ${size}px 0 0`,
    animationName: loading,
    animationDuration: '2s',
    animationIterationCount: 'infinite',
    animationTimingFunction: 'linear',
  },
});

const DataLoading = () => {
  return (
    <Center style={{ height: 80 }}>
      <div {...stylex.props(styles.loader)} />
    </Center>
  );
};

export default DataLoading;
