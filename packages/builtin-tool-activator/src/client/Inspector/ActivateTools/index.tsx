'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import { type BuiltinInspectorProps } from '@lobechat/types';
import { Tooltip } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ActivatedToolInfo, ActivateToolsParams, ActivateToolsState } from '../../../types';

export const ActivateToolsInspector = memo<
  BuiltinInspectorProps<ActivateToolsParams, ActivateToolsState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const identifiers = args?.identifiers || partialArgs?.identifiers;
  const activatedTools = pluginState?.activatedTools;
  const notFoundList = pluginState?.notFound ?? [];
  const requestedTools: ActivatedToolInfo[] =
    identifiers?.map((id) => ({ apiCount: 0, identifier: id, name: id })) ?? [];
  const visibleTools =
    activatedTools && activatedTools.length > 0 ? activatedTools : requestedTools;

  const active = isArgumentsStreaming || isLoading;
  const names = visibleTools.map((tool) => tool.name).join(', ');

  return (
    <InspectorRow
      active={active}
      subject={names}
      title={t('builtins.lobe-activator.apiName.activateTools')}
      meta={
        !active &&
        notFoundList.length > 0 && (
          <Tooltip title={notFoundList.join(', ')}>
            <span>
              {t('builtins.lobe-activator.inspector.activateTools.notFoundCount', {
                count: notFoundList.length,
              })}
            </span>
          </Tooltip>
        )
      }
    />
  );
});

ActivateToolsInspector.displayName = 'ActivateToolsInspector';
