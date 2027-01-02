'use client';

import SettingsSectionSkeleton from '../Section';
import { useSkeletonText } from '../useSkeletonText';
import type { SettingsTabSkeleton } from './types';

/** One group whose rows depend on whether this computer was added, so only one is drawn. */
export const AdvancedSecurityFormSkeleton = () => {
  const text = useSkeletonText('setting');

  return (
    <SettingsSectionSkeleton
      groups={[
        {
          control: { height: 32, width: 160 },
          rows: 1,
          title: text('deviceSecurity.title', 80, 18),
        },
      ]}
    />
  );
};

const AdvancedSecuritySkeleton: SettingsTabSkeleton = { Body: AdvancedSecurityFormSkeleton };

export default AdvancedSecuritySkeleton;
