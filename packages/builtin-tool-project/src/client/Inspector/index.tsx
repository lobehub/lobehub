'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ProjectApiNameType, ProjectToolState } from '../../types';
import { ProjectApiName, ProjectIdentifier } from '../../types';

type Props = BuiltinInspectorProps<Record<string, any>, ProjectToolState>;

const createInspector = (apiName: ProjectApiNameType) => {
  const Inspector = memo<Props>((props) => {
    const { t } = useTranslation('plugin');
    const args = { ...props.partialArgs, ...props.args };
    // The folder being added or the runner being removed; nothing for reads.
    const subject = args.path ?? args.runnerId;
    const busy = !!(props.isArgumentsStreaming || props.isLoading);

    return (
      <InspectorRow
        active={busy}
        subject={typeof subject === 'string' && subject}
        title={t(`builtins.${ProjectIdentifier}.apiName.${apiName}`)}
      />
    );
  });
  Inspector.displayName = `Project${apiName}Inspector`;
  return Inspector as unknown as BuiltinInspector;
};

export const ProjectInspectors: Record<string, BuiltinInspector> = Object.fromEntries(
  Object.values(ProjectApiName).map((apiName) => [apiName, createInspector(apiName)]),
);
