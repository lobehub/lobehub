'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import {
  type CreateWorkArgs,
  type DeleteWorkState,
  WorkApiName,
  type WorkState,
  type WorkToolErrorState,
} from '../../types';

type InspectorState = Partial<DeleteWorkState & WorkState & WorkToolErrorState>;

/**
 * The header line of every Work call: the action, the Work's title once known
 * (from the arguments while they stream, from the result afterwards), then the
 * collection's image count or a failure mark. One component for all APIs.
 */
const WorkInspector = ({
  apiName,
  args,
  isArgumentsStreaming,
  isLoading,
  partialArgs,
  pluginState,
  result,
}: BuiltinInspectorProps<Partial<CreateWorkArgs>, InspectorState>) => {
  const { t } = useTranslation('plugin');
  const params = args ?? partialArgs ?? {};
  const pending = isArgumentsStreaming || isLoading;

  const subject =
    pluginState?.work?.title?.trim() ||
    pluginState?.deleted?.title?.trim() ||
    (apiName === WorkApiName.deleteWork ? undefined : params.title?.trim());

  const failed = !pending && (!!pluginState?.error || !!result?.error);
  const imageCount = pending ? undefined : pluginState?.work?.imageCount;

  return (
    <InspectorRow
      active={pending}
      error={failed && t('builtins.builtin-work.inspector.failed')}
      subject={subject}
      title={t(`builtins.builtin-work.apiName.${apiName}` as any)}
      meta={
        typeof imageCount === 'number' &&
        !failed &&
        t('builtins.builtin-work.inspector.images', { count: imageCount })
      }
    />
  );
};

export const WorkInspectors: Record<string, BuiltinInspector> = Object.fromEntries(
  Object.values(WorkApiName).map((api) => [api, WorkInspector as BuiltinInspector]),
);
