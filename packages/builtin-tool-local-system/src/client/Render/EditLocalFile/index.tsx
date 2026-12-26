import type { EditLocalFileState } from '@lobechat/builtin-tool-local-system';
import { ToolResult, ToolResultDiff, ToolResultStatus } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Skeleton } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

const EditLocalFile = memo<BuiltinRenderProps<any, EditLocalFileState>>(
  ({ args, pluginState, pluginError }) => {
    const { t } = useTranslation('plugin');

    if (!args) return <Skeleton.Text rows={4} />;

    if (pluginError)
      return (
        <ToolResult>
          <ToolResultStatus title={t('toolResult.failed')} tone={'error'}>
            {pluginError.message}
          </ToolResultStatus>
        </ToolResult>
      );

    if (!pluginState?.diffText) return null;

    return (
      <ToolResult>
        {/* Support both IPC format (file_path) and ComputerRuntime format (path) */}
        <ToolResultDiff fileName={args.file_path || args.path || ''} patch={pluginState.diffText} />
      </ToolResult>
    );
  },
);

EditLocalFile.displayName = 'EditLocalFile';

export default EditLocalFile;
