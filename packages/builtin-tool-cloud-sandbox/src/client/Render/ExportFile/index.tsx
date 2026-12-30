'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import {
  ToolResult,
  ToolResultList,
  ToolResultRow,
  ToolResultStatus,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { formatSize } from '@lobechat/utils/format';
import { ActionIcon, MaterialFileTypeIcon } from '@lobehub/ui';
import { DownloadIcon } from 'lucide-react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import type { ExportFileState } from '../../../types';

interface ExportFileParams {
  path: string;
}

const ExportFile = memo<BuiltinRenderProps<ExportFileParams, ExportFileState, string>>(
  ({ args, content, pluginState }) => {
    const { t } = useTranslation(['plugin', 'common']);

    const handleDownload = useCallback(async () => {
      if (!pluginState?.downloadUrl || !pluginState?.filename) return;

      try {
        // Fetch the file content to bypass cross-origin download restrictions
        const response = await fetch(pluginState.downloadUrl);
        const blob = await response.blob();

        // Create a blob URL and trigger download
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = pluginState.filename;
        document.body.append(link);
        link.click();
        link.remove();

        // Clean up the blob URL
        URL.revokeObjectURL(blobUrl);
      } catch {
        // Fallback: open in new tab if fetch fails
        window.open(pluginState.downloadUrl, '_blank');
      }
    }, [pluginState?.downloadUrl, pluginState?.filename]);

    if (!pluginState) return null;

    if (!pluginState.success)
      return (
        <ToolResult>
          <ToolResultStatus
            title={t('builtins.lobe-cloud-sandbox.exportFile.failed')}
            tone={'error'}
          >
            {content}
          </ToolResultStatus>
        </ToolResult>
      );

    const filename = pluginState.filename || args.path;

    return (
      <ToolResult>
        <ToolResultList>
          <ToolResultRow
            meta={pluginState.size ? formatSize(pluginState.size) : undefined}
            title={filename}
            actions={
              pluginState.downloadUrl && (
                <ActionIcon
                  icon={DownloadIcon}
                  size={'small'}
                  title={t('download', { ns: 'common' })}
                  onClick={handleDownload}
                />
              )
            }
            icon={
              <MaterialFileTypeIcon
                filename={filename}
                size={ICON_SIZE.xl}
                type={'file'}
                variant={'raw'}
              />
            }
          />
        </ToolResultList>
      </ToolResult>
    );
  },
);

ExportFile.displayName = 'ExportFile';

export default ExportFile;
