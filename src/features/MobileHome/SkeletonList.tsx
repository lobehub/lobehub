'use client';

import { Flexbox, Skeleton } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import { densityTokens } from '@/styles/density.stylex';

// The antd-era `.ant-skeleton-header` and `> li` rules are gone: lobe-ui's
// Skeleton renders neither, so they matched nothing.
const styles = stylex.create({
  item: {
    display: 'flex',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'center',

    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
    borderRadius: cssVar.borderRadius,

    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  paragraph: {
    marginBlockStart: '8px !important',
    marginBlockEnd: '0 !important',
  },
  title: {
    height: '16px !important',
    marginBlockEnd: '0 !important',
  },
});

interface SkeletonListProps {
  count?: number;
}

const SkeletonList = memo<SkeletonListProps>(({ count = 4 }) => {
  return (
    <Flexbox gap={4}>
      {Array.from({ length: count }).map((_, index) => (
        <Flexbox
          horizontal
          align="center"
          className={stylex.props(styles.item).className}
          gap={12}
          key={index}
        >
          <Skeleton.Avatar
            shape="square"
            size={40}
            style={{ borderRadius: cssVar.borderRadius, flex: 'none' }}
          />
          <Flexbox flex={1} style={{ overflow: 'hidden' }}>
            <Flexbox gap={16} width={'100%'}>
              <Skeleton.Text className={stylex.props(styles.title).className} width={'60%'} />
              <Skeleton.Text className={stylex.props(styles.paragraph).className} width={'80%'} />
            </Flexbox>
          </Flexbox>
        </Flexbox>
      ))}
    </Flexbox>
  );
});

export default SkeletonList;
