'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import { memo } from 'react';

import type { RemoveIdentityMemoryParams } from '../../types';
import { asText } from './memoryArgs';

export interface RemovedIdentityCardProps {
  data?: RemoveIdentityMemoryParams;
}

/** A deletion has nothing left to show but why it was made. */
export const RemovedIdentityCard = memo<RemovedIdentityCardProps>(({ data }) => {
  const reason = asText(data?.reason);
  if (!reason) return null;

  return (
    <ToolResult>
      <ToolResultText>{reason}</ToolResultText>
    </ToolResult>
  );
});

RemovedIdentityCard.displayName = 'RemovedIdentityCard';

export default RemovedIdentityCard;
