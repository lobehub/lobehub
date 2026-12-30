import { getBuiltinPlaceholder } from '@lobechat/builtin-tools/placeholders';
import { getBuiltinStreaming } from '@lobechat/builtin-tools/streamings';
import { ToolResult, ToolResultSection } from '@lobechat/shared-tool-ui/tool-result';
import { safeParseJSON } from '@lobechat/utils';
import { memo } from 'react';

import Arguments from '../Arguments';

interface LoadingPlaceholderProps {
  apiName: string;
  identifier: string;
  loading?: boolean;
  messageId: string;
  requestArgs?: string;
  toolCallId: string;
}

const LoadingPlaceholder = memo<LoadingPlaceholderProps>(
  ({ identifier, requestArgs, apiName, loading, toolCallId, messageId }) => {
    const Render =
      getBuiltinPlaceholder(identifier, apiName) || getBuiltinStreaming(identifier, apiName);

    if (Render) {
      return (
        <Render
          apiName={apiName}
          args={safeParseJSON(requestArgs) || {}}
          identifier={identifier}
          messageId={messageId}
          toolCallId={toolCallId}
        />
      );
    }

    return (
      <ToolResult>
        <ToolResultSection flush>
          <Arguments
            arguments={requestArgs}
            identifier={identifier}
            loading={loading}
            messageId={messageId}
          />
        </ToolResultSection>
      </ToolResult>
    );
  },
);

export default LoadingPlaceholder;
