'use client';

import { memo } from 'react';

import SkeletonBar from '@/components/Skeleton/Bar';
import { sx } from '@/styles/sx';

import {
  taskDetailLayoutFallback,
  taskDetailLayoutStyles as styles,
} from './taskDetailLayoutStyles';

/**
 * Stands in for a property control that renders from the assignee agent's
 * config while that config is loading, so the control never shows another
 * agent's model or runtime first.
 */
const AssigneeConfigPlaceholder = memo<{ width?: number }>(({ width = 140 }) => (
  <div
    aria-busy
    data-testid={'assignee-config-placeholder'}
    {...sx(styles.propertyControl, taskDetailLayoutFallback.propertyControl)}
  >
    <SkeletonBar height={20} width={width} />
  </div>
));

AssigneeConfigPlaceholder.displayName = 'AssigneeConfigPlaceholder';

export default AssigneeConfigPlaceholder;
