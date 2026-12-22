'use client';

import type { BuiltinInspectorProps } from '@lobechat/types';
import { cx } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Check } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { highlightTextStyles, inspectorTextStyles, shinyTextStyles } from '@/styles';

import { MemoryApiName } from '../../../types';

const styles = stylex.create({ statusIcon: { marginBlockEnd: '-2px', marginInlineStart: '4px' } });

type LayerIdKey = 'activityId' | 'contextId' | 'preferenceId';

type LayerUpdateApiName =
  | typeof MemoryApiName.updateActivityMemory
  | typeof MemoryApiName.updateContextMemory
  | typeof MemoryApiName.updatePreferenceMemory;

type LayerRemoveApiName =
  | typeof MemoryApiName.removeActivityMemory
  | typeof MemoryApiName.removeContextMemory
  | typeof MemoryApiName.removePreferenceMemory;

type LayerWriteInspectorProps = BuiltinInspectorProps<
  { id?: string },
  Partial<Record<LayerIdKey, string>>
>;

/** Header of an update*Memory call for the context, preference or activity layer. */
const createUpdateInspector = (apiName: LayerUpdateApiName, displayName: string) => {
  const Inspector = memo<LayerWriteInspectorProps>(({ isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');

    return (
      <div className={inspectorTextStyles.root}>
        <span className={cx((isArgumentsStreaming || isLoading) && shinyTextStyles.shinyText)}>
          {t(`builtins.lobe-user-memory.apiName.${apiName}` as const)}
        </span>
      </div>
    );
  });
  Inspector.displayName = displayName;

  return Inspector;
};

/** Header of a remove*Memory call: names the removed id and confirms success. */
const createRemoveInspector = (
  apiName: LayerRemoveApiName,
  idKey: LayerIdKey,
  displayName: string,
) => {
  const Inspector = memo<LayerWriteInspectorProps>(
    ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
      const { t } = useTranslation('plugin');
      const id = args?.id || partialArgs?.id;
      const title = t(`builtins.lobe-user-memory.apiName.${apiName}` as const);

      if (isArgumentsStreaming && !id) {
        return (
          <div className={inspectorTextStyles.root}>
            <span className={shinyTextStyles.shinyText}>{title}</span>
          </div>
        );
      }

      return (
        <div className={inspectorTextStyles.root}>
          <span className={cx((isArgumentsStreaming || isLoading) && shinyTextStyles.shinyText)}>
            {title}
          </span>
          {id && (
            <>
              :<span className={highlightTextStyles.warning}>{id}</span>
            </>
          )}
          {!isLoading && pluginState?.[idKey] && (
            <Check
              className={stylex.props(styles.statusIcon).className}
              color={cssVar.colorSuccess}
              size="1em"
            />
          )}
        </div>
      );
    },
  );
  Inspector.displayName = displayName;

  return Inspector;
};

export const UpdateContextMemoryInspector = createUpdateInspector(
  MemoryApiName.updateContextMemory,
  'UpdateContextMemoryInspector',
);
export const RemoveContextMemoryInspector = createRemoveInspector(
  MemoryApiName.removeContextMemory,
  'contextId',
  'RemoveContextMemoryInspector',
);
export const UpdatePreferenceMemoryInspector = createUpdateInspector(
  MemoryApiName.updatePreferenceMemory,
  'UpdatePreferenceMemoryInspector',
);
export const RemovePreferenceMemoryInspector = createRemoveInspector(
  MemoryApiName.removePreferenceMemory,
  'preferenceId',
  'RemovePreferenceMemoryInspector',
);
export const UpdateActivityMemoryInspector = createUpdateInspector(
  MemoryApiName.updateActivityMemory,
  'UpdateActivityMemoryInspector',
);
export const RemoveActivityMemoryInspector = createRemoveInspector(
  MemoryApiName.removeActivityMemory,
  'activityId',
  'RemoveActivityMemoryInspector',
);
