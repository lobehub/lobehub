'use client';

import type { ModifyNodesArgs, ModifyOperation } from '@lobechat/editor-runtime';
import { ToolResult, ToolResultList, ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Icon } from '@lobehub/ui';
import { Minus, PencilLine, Plus } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ModifyNodesState } from '../../../types';
import { litexmlToText } from './litexmlToText';

const ACTIONS = {
  insert: { icon: Plus, label: 'builtins.builtin-page-agent.apiName.modifyNodes.addNodes' },
  modify: { icon: PencilLine, label: 'builtins.builtin-page-agent.render.modifyNodes.editNodes' },
  remove: { icon: Minus, label: 'builtins.builtin-page-agent.apiName.modifyNodes.deleteNodes' },
} as const;

const operationText = (operation: ModifyOperation) =>
  operation.action === 'remove' ? '' : litexmlToText([operation.litexml].flat().join('\n'));

/** Each edit by the text it wrote. A deletion, or an edit without text, by what it did. */
export const ModifyNodesRender = memo<BuiltinRenderProps<ModifyNodesArgs, ModifyNodesState>>(
  ({ args, pluginState }) => {
    const { t } = useTranslation('plugin');
    const operations = args?.operations;
    if (!Array.isArray(operations) || operations.length === 0) return null;

    return (
      <ToolResult>
        <ToolResultList>
          {operations.map((operation, index) => {
            const action = ACTIONS[operation.action];
            const text = operationText(operation);
            const result = pluginState?.results?.[index];
            const label = t(action.label);

            return (
              <ToolResultRow
                error={result?.success === false && (result.error || t('toolResult.failed'))}
                icon={<Icon icon={action.icon} />}
                key={index}
                meta={text ? label : undefined}
                title={text || label}
              />
            );
          })}
        </ToolResultList>
      </ToolResult>
    );
  },
);

ModifyNodesRender.displayName = 'ModifyNodesRender';

export default ModifyNodesRender;
