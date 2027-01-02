'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { MemoryApiName } from '../../../types';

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
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        title={t(`builtins.builtin-user-memory.apiName.${apiName}` as const)}
      />
    );
  });
  Inspector.displayName = displayName;

  return Inspector;
};

/** Header of a remove*Memory call: names the removed id. */
const createRemoveInspector = (apiName: LayerRemoveApiName, displayName: string) => {
  const Inspector = memo<LayerWriteInspectorProps>(
    ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
      const { t } = useTranslation('plugin');
      const id = args?.id || partialArgs?.id;
      return (
        <InspectorRow
          active={isArgumentsStreaming || isLoading}
          code={true}
          subject={id}
          title={t(`builtins.builtin-user-memory.apiName.${apiName}` as const)}
        />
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
  'RemoveContextMemoryInspector',
);
export const UpdatePreferenceMemoryInspector = createUpdateInspector(
  MemoryApiName.updatePreferenceMemory,
  'UpdatePreferenceMemoryInspector',
);
export const RemovePreferenceMemoryInspector = createRemoveInspector(
  MemoryApiName.removePreferenceMemory,
  'RemovePreferenceMemoryInspector',
);
export const UpdateActivityMemoryInspector = createUpdateInspector(
  MemoryApiName.updateActivityMemory,
  'UpdateActivityMemoryInspector',
);
export const RemoveActivityMemoryInspector = createRemoveInspector(
  MemoryApiName.removeActivityMemory,
  'RemoveActivityMemoryInspector',
);
