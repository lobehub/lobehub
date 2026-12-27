'use client';

import type { ModifyNodesArgs } from '@lobechat/editor-runtime';
import { InspectorRow, LineStats } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ModifyNodesState } from '../../../types';

export const ModifyNodesInspector = memo<BuiltinInspectorProps<ModifyNodesArgs, ModifyNodesState>>(
  ({ args, partialArgs, isArgumentsStreaming }) => {
    const { t } = useTranslation('plugin');

    // Count operations by type
    const counts = useMemo(() => {
      const ops = args?.operations || partialArgs?.operations;
      // During streaming, operations may be a partial object instead of array
      if (!Array.isArray(ops)) return { insert: 0, modify: 0, remove: 0 };

      return ops.reduce(
        (acc, op) => {
          switch (op.action) {
            case 'insert': {
              acc.insert++;
              break;
            }
            case 'modify': {
              acc.modify++;
              break;
            }
            case 'remove': {
              {
                acc.remove++;
                // No default
              }
              break;
            }
          }
          return acc;
        },
        { insert: 0, modify: 0, remove: 0 },
      );
    }, [args?.operations, partialArgs?.operations]);

    const hasOperations = counts.insert > 0 || counts.modify > 0 || counts.remove > 0;

    return (
      <InspectorRow
        active={isArgumentsStreaming}
        meta={[
          <LineStats
            hideZeroDeltas
            key="nodes"
            linesAdded={counts.insert}
            linesDeleted={counts.remove}
          />,
          counts.modify > 0 && `~${counts.modify}`,
        ]}
        title={t(
          isArgumentsStreaming && !hasOperations
            ? 'builtins.builtin-page-agent.apiName.modifyNodes.init'
            : 'builtins.builtin-page-agent.apiName.modifyNodes',
        )}
      />
    );
  },
);

ModifyNodesInspector.displayName = 'ModifyNodesInspector';

export default ModifyNodesInspector;
