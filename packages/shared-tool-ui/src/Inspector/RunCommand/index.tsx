'use client';

import type { RunCommandState } from '@lobechat/tool-runtime';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { type ComponentType, memo } from 'react';
import { useTranslation } from 'react-i18next';

import { InspectorRow } from '../../components/InspectorRow';
import { getDeviceCommand } from '../../utils/deviceCommand';
import { getCommandFailure, getRunCommandDisplayCommand } from '../../utils/runCommand';
import { DeviceCommandInspector } from '../DeviceCommand';

interface RunCommandArgs {
  background?: boolean;
  command: string;
  description?: string;
  timeout?: number;
}

export interface RunCommandInspectorProps extends BuiltinInspectorProps<
  RunCommandArgs,
  RunCommandState
> {
  /**
   * Mark of the program that runs (e.g. Node.js / Git / Python). It leads the row.
   */
  icon?: ComponentType<{ className?: string; size?: number | string }>;
  /** i18n key for the API name label, e.g. 'builtins.lobe-local-system.apiName.runCommand' */
  translationKey: string;
}

export const RunCommandInspector = memo<RunCommandInspectorProps>((props) => {
  const {
    args,
    partialArgs,
    isArgumentsStreaming,
    pluginState,
    isLoading,
    result,
    translationKey,
    icon: BrandIcon,
  } = props;
  const { t } = useTranslation('plugin');

  const deviceCommand = getDeviceCommand(args?.command || partialArgs?.command);
  if (deviceCommand) {
    return <DeviceCommandInspector {...props} deviceCommand={deviceCommand} />;
  }

  const command = getRunCommandDisplayCommand(args?.command || partialArgs?.command);
  const description = args?.description || partialArgs?.description;
  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      code={!description}
      error={active ? undefined : getCommandFailure(pluginState, result?.error)}
      icon={BrandIcon && <BrandIcon size="1em" />}
      subject={description || command}
      title={t(translationKey as any)}
    />
  );
});

RunCommandInspector.displayName = 'RunCommandInspector';

/**
 * Factory to create a RunCommandInspector with a bound translation key.
 * Use this in each package's inspector registry to avoid wrapper components.
 */
export const createRunCommandInspector = (translationKey: string) => {
  const Inspector = memo<BuiltinInspectorProps<RunCommandArgs, RunCommandState>>((props) => (
    <RunCommandInspector {...props} translationKey={translationKey} />
  ));
  Inspector.displayName = 'RunCommandInspector';
  return Inspector;
};
