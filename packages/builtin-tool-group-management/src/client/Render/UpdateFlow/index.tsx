'use client';

import type { BuiltinRenderProps, GroupFlowUpdateState } from '@lobechat/types';
import { memo } from 'react';

import UpdateCard from '@/features/GroupFlow/UpdateCard';

import type { UpdateFlowParams } from '../../../types';

export const UpdateFlowRender = memo<BuiltinRenderProps<UpdateFlowParams, GroupFlowUpdateState>>(
  ({ pluginState }) => <UpdateCard state={pluginState} />,
);

UpdateFlowRender.displayName = 'UpdateFlowRender';

export default UpdateFlowRender;
