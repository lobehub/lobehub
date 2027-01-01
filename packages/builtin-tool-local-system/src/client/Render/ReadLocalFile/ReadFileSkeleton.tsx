import { ToolResult, ToolResultSection } from '@lobechat/shared-tool-ui/tool-result';
import { Skeleton } from '@lobehub/ui';
import { memo } from 'react';

const ReadFileSkeleton = memo(() => (
  <ToolResult>
    <ToolResultSection>
      <Skeleton.Text rows={3} />
    </ToolResultSection>
  </ToolResult>
));

export default ReadFileSkeleton;
