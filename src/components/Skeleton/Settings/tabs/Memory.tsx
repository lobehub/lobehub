'use client';

import { ENABLE_BUSINESS_FEATURES } from '@lobechat/business-const';

import { SettingsFormSkeleton, SWITCH_CONTROL } from '../Section';
import { useSkeletonText } from '../useSkeletonText';
import type { SettingsTabSkeleton } from './types';

/** One filled group: the enable switch, the effort slider (~180x44 with its marks) and nightly review. */
const Body = () => {
  const text = useSkeletonText('setting');

  return (
    <SettingsFormSkeleton
      groups={[
        {
          items: [
            {
              control: SWITCH_CONTROL,
              desc: text('memory.enabled.desc', 240, 12),
              label: text('memory.enabled.title', 96, 14),
              layout: 'horizontal',
              minWidth: undefined,
            },
            {
              control: { height: 44, width: 180 },
              desc: text('memory.effort.desc', 240, 12),
              label: text('memory.effort.title', 96, 14),
              layout: 'horizontal',
              minWidth: undefined,
            },
            ...(ENABLE_BUSINESS_FEATURES
              ? [
                  {
                    control: SWITCH_CONTROL,
                    desc: text('memory.nightlyReview.desc', 240, 12),
                    label: text('memory.nightlyReview.title', 96, 14),
                    layout: 'horizontal' as const,
                    minWidth: undefined,
                  },
                ]
              : []),
          ],
          title: text('memory.title', 80, 16),
        },
      ]}
    />
  );
};

const MemorySkeleton: SettingsTabSkeleton = { Body };

export default MemorySkeleton;
