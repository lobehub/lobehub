'use client';

import { Flexbox } from '@lobehub/ui';

import { DeviceDetailSkeleton, DeviceListSkeleton } from '@/features/DeviceManager/Skeleton';

import SkeletonBar from '../../Bar';
import type { SettingsTabSkeleton, SettingsTabSkeletonProps } from './types';

/**
 * `/settings/devices` is the device list (the personal pool has no visibility
 * tabs, so its add + refresh actions sit in the settings header);
 * `/settings/devices/:id` is one device's detail page. Both reuse the skeletons
 * `DeviceManager` and `DeviceDetailPage` show while their data loads.
 */
const Body = ({ sub }: SettingsTabSkeletonProps) =>
  sub ? <DeviceDetailSkeleton /> : <DeviceListSkeleton />;

/** "Add device" + refresh buttons, list page only. */
const PageActions = ({ sub }: SettingsTabSkeletonProps) =>
  sub ? null : (
    <Flexbox horizontal align={'center'} gap={8}>
      <SkeletonBar height={32} width={132} />
      <SkeletonBar height={32} width={32} />
    </Flexbox>
  );

const DevicesSkeleton: SettingsTabSkeleton = { Body, PageActions };

export default DevicesSkeleton;
