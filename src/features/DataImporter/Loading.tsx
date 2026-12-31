'use client';

import {
  Center,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the build's CSS minifier drops the zero blur and spread from StyleX keyframe box-shadow lists
  createStaticStyles,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the build's CSS minifier drops the zero blur and spread from StyleX keyframe box-shadow lists
  keyframes,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { sx } from '@/styles/sx';

const size = 28;

const loading = keyframes`
  12.5% {
    box-shadow:
      ${size}px -${size}px 0 0,
      ${size * 2}px -${size}px 0 0,
      ${size * 3}px -${size}px 0 5px,
      ${size}px 0 0 5px,
      ${size * 2}px 0 0 0,
      ${size * 3}px 0 0 5px,
      ${size}px ${size}px 0 0,
      ${size * 2}px ${size}px 0 0,
      ${size * 3}px ${size}px 0 0;
  }

  25% {
    box-shadow:
      ${size}px -${size}px 0 5px,
      ${size * 2}px -${size}px 0 0,
      ${size * 3}px -${size}px 0 5px,
      ${size}px 0 0 0,
      ${size * 2}px 0 0 0,
      ${size * 3}px 0 0 0,
      ${size}px ${size}px 0 0,
      ${size * 2}px ${size}px 0 5px,
      ${size * 3}px ${size}px 0 0;
  }

  50% {
    box-shadow:
      ${size}px -${size}px 0 5px,
      ${size * 2}px -${size}px 0 5px,
      ${size * 3}px -${size}px 0 0,
      ${size}px 0 0 0,
      ${size * 2}px 0 0 0,
      ${size * 3}px 0 0 0,
      ${size}px ${size}px 0 0,
      ${size * 2}px ${size}px 0 0,
      ${size * 3}px ${size}px 0 5px;
  }

  62.5% {
    box-shadow:
      ${size}px -${size}px 0 0,
      ${size * 2}px -${size}px 0 0,
      ${size * 3}px -${size}px 0 0,
      ${size}px 0 0 5px,
      ${size * 2}px 0 0 0,
      ${size * 3}px 0 0 0,
      ${size}px ${size}px 0 0,
      ${size * 2}px ${size}px 0 5px,
      ${size * 3}px ${size}px 0 5px;
  }

  75% {
    box-shadow:
      ${size}px -${size}px 0 0,
      ${size * 2}px -${size}px 0 5px,
      ${size * 3}px -${size}px 0 0,
      ${size}px 0 0 0,
      ${size * 2}px 0 0 0,
      ${size * 3}px 0 0 5px,
      ${size}px ${size}px 0 0,
      ${size * 2}px ${size}px 0 0,
      ${size * 3}px ${size}px 0 5px;
  }

  87.5% {
    box-shadow:
      ${size}px -${size}px 0 0,
      ${size * 2}px -${size}px 0 5px,
      ${size * 3}px -${size}px 0 0,
      ${size}px 0 0 0,
      ${size * 2}px 0 0 5px,
      ${size * 3}px 0 0 0,
      ${size}px ${size}px 0 5px,
      ${size * 2}px ${size}px 0 0,
      ${size * 3}px ${size}px 0 0;
  }
`;

// The keyframes stay on emotion so the animation keeps its exact frames: compiled
// through StyleX, the minifier rewrites `28px -28px 0 0` to `28px -28px`.
const fallback = createStaticStyles(({ css }) => ({
  loader: css`
    animation: ${loading} 2s infinite linear;
  `,
}));

const styles = stylex.create({
  loader: {
    transform: `translateX(-${size * 2}px)`,
    aspectRatio: 1,
    width: '6px',
    borderRadius: '50%',
    color: cssVar.colorPrimary,
    boxShadow: `${size}px -${size}px 0 0, ${size * 2}px -${size}px 0 0, ${size * 3}px -${size}px 0 0, ${size}px 0 0 5px, ${size * 2}px 0 0 5px, ${size * 3}px 0 0 5px, ${size}px ${size}px 0 0, ${size * 2}px ${size}px 0 0, ${size * 3}px ${size}px 0 0`,
  },
});

const DataLoading = () => {
  return (
    <Center style={{ height: 80 }}>
      <div {...sx(styles.loader, fallback.loader)} />
    </Center>
  );
};

export default DataLoading;
