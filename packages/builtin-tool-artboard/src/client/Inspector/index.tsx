'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ArtboardApiNameType, ArtboardToolState } from '../../types';
import { ArtboardApiName, ArtboardIdentifier } from '../../types';

type Props = BuiltinInspectorProps<Record<string, any>, ArtboardToolState>;

const createInspector = (apiName: ArtboardApiNameType) => {
  const Inspector = memo<Props>((props) => {
    const { t } = useTranslation('plugin');
    const args = { ...props.partialArgs, ...props.args };
    const subject = args.path ?? props.pluginState?.title ?? args.title ?? args.id;
    const busy = !!(props.isArgumentsStreaming || props.isLoading);

    return (
      <InspectorRow
        active={busy}
        subject={subject}
        title={t(`builtins.${ArtboardIdentifier}.apiName.${apiName}`)}
      />
    );
  });
  Inspector.displayName = `Artboard${apiName}Inspector`;
  return Inspector as unknown as BuiltinInspector;
};

export const ArtboardInspectors: Record<string, BuiltinInspector> = Object.fromEntries(
  Object.values(ArtboardApiName).map((apiName) => [apiName, createInspector(apiName)]),
);
