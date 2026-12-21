'use client';

import { Flexbox, Skeleton } from '@lobehub/ui';
import { memo } from 'react';

/** Placeholder in the consent page's shape: app tiles, title, account row, permissions, buttons. */
const InteractionDetailsSkeleton = memo(() => (
  <Flexbox gap={20} style={{ paddingBlockStart: 8 }} width={'min(100%,400px)'}>
    <Flexbox align={'center'} gap={16}>
      <Flexbox horizontal align={'center'} gap={38}>
        <Skeleton.Avatar shape={'square'} size={48} />
        <Skeleton.Avatar shape={'square'} size={48} />
      </Flexbox>
      <Flexbox align={'center'} gap={8} width={'100%'}>
        <Skeleton height={24} width={260} />
        <Skeleton height={14} width={96} />
      </Flexbox>
    </Flexbox>
    <Flexbox gap={16}>
      <Flexbox horizontal align={'center'} gap={12} style={{ padding: '12px 14px' }}>
        <Skeleton.Avatar size={32} />
        <Skeleton.Text rows={2} style={{ flex: 1 }} width={['40%', '60%']} />
      </Flexbox>
      {[0, 1, 2].map((row) => (
        <Flexbox horizontal gap={12} key={row} style={{ paddingBlock: 12 }}>
          <Skeleton.Avatar shape={'square'} size={32} />
          <Skeleton.Text rows={2} style={{ flex: 1 }} width={['55%', '75%']} />
        </Flexbox>
      ))}
    </Flexbox>
    <Flexbox horizontal gap={12} style={{ paddingBlock: 8 }}>
      <Skeleton height={40} radius={8} style={{ flex: 1 }} />
      <Skeleton height={40} radius={8} style={{ flex: 1 }} />
    </Flexbox>
  </Flexbox>
));

InteractionDetailsSkeleton.displayName = 'OAuthInteractionDetailsSkeleton';

export default InteractionDetailsSkeleton;
