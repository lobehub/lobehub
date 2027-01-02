'use client';

import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import RunCard from '@/features/GroupFlow/RunCard';

import type { RunFlowStepParams } from '../../../types';

export const RunFlowStepRender = memo<BuiltinRenderProps<RunFlowStepParams>>(({ messageId }) => (
  <RunCard messageId={messageId} />
));

RunFlowStepRender.displayName = 'RunFlowStepRender';

export default RunFlowStepRender;
