import { ICON_SIZE } from '@lobechat/const/iconSize';
import { useToolRenderCapabilities } from '@lobechat/shared-tool-ui';
import { ToolResult, ToolResultList, ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import FileIcon from '@/components/FileIcon';

interface MoveFilesArgs {
  items?: Array<{ newPath: string; oldPath: string }>;
  operations?: Array<{ destination: string; source: string }>;
}

const baseName = (path: string) => path.split('/').findLast(Boolean) || path;

const MoveLocalFiles = memo<BuiltinRenderProps<MoveFilesArgs>>(({ args }) => {
  const { t } = useTranslation('plugin');
  const { displayRelativePath = (path: string) => path } = useToolRenderCapabilities();

  // Support both IPC format (items) and ComputerRuntime format (operations)
  const moveItems = (args?.items || args?.operations || []).map((item: any) => ({
    newPath: item.newPath || item.destination || '',
    oldPath: item.oldPath || item.source || '',
  }));

  if (moveItems.length === 0) return null;

  return (
    <ToolResult>
      <ToolResultList>
        {moveItems.map(({ newPath, oldPath }, index) => (
          <ToolResultRow
            icon={<FileIcon fileName={baseName(newPath)} size={ICON_SIZE.xl} variant={'raw'} />}
            key={index}
            title={baseName(newPath)}
            description={
              <>
                <Text ellipsis fontSize={12} title={oldPath} type={'secondary'}>
                  {t('toolResult.move.from', { path: displayRelativePath(oldPath) })}
                </Text>
                <Text ellipsis fontSize={12} title={newPath} type={'secondary'}>
                  {t('toolResult.move.to', { path: displayRelativePath(newPath) })}
                </Text>
              </>
            }
          />
        ))}
      </ToolResultList>
    </ToolResult>
  );
});

export default MoveLocalFiles;
