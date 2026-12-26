'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CanvasApiNameType, CanvasSaveState } from '../../types';
import { CanvasApiName, CanvasIdentifier } from '../../types';

type Props = BuiltinInspectorProps<Record<string, any>, CanvasSaveState>;

const createInspector = (apiName: CanvasApiNameType) => {
  const Inspector = memo<Props>((props) => {
    const { t } = useTranslation('plugin');
    const args = { ...props.partialArgs, ...props.args };
    const issueCount = props.pluginState?.issues?.length ?? 0;
    const isSave = apiName === CanvasApiName.createCanvas || apiName === CanvasApiName.updateCanvas;
    const subject = isSave
      ? (props.pluginState?.title ?? args.title ?? args.canvasId)
      : args.canvasId;
    const busy = !!(props.isArgumentsStreaming || props.isLoading);

    return (
      <InspectorRow
        active={busy}
        error={issueCount > 0 && t('builtins.inspector.issues', { count: issueCount })}
        subject={subject}
        title={t(`builtins.${CanvasIdentifier}.apiName.${apiName}`)}
      />
    );
  });
  Inspector.displayName = `Canvas${apiName}Inspector`;
  return Inspector as unknown as BuiltinInspector;
};

export const CanvasInspectors: Record<string, BuiltinInspector> = Object.fromEntries(
  Object.values(CanvasApiName).map((apiName) => [apiName, createInspector(apiName)]),
);
