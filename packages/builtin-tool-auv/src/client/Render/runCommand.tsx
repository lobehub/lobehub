'use client';

import type { AuvRunCommandResult } from '@lobechat/device-control/computer-use';
import { RunCommandRender } from '@lobechat/shared-tool-ui/renders';
import { ToolResultImages } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import { formatAuvCommand } from '../../commands';
import type { AuvRunCommandParams } from '../../types';

const formatOutput = (output: unknown): string => {
  if (output === undefined || output === null) return '';
  return typeof output === 'string' ? output : JSON.stringify(output, null, 2);
};

/** A capture shows the picture it took, any other action its command and output. */
export const AuvRunCommandRender = ({
  args,
  pluginState,
  ...props
}: BuiltinRenderProps<Partial<AuvRunCommandParams>, Partial<AuvRunCommandResult>>) => {
  const { t } = useTranslation('plugin');
  const images = pluginState?.images?.filter(({ url }) => !!url) ?? [];
  if (images.length > 0)
    return (
      <ToolResultImages
        alt={t('builtins.builtin-computer-use.inspector.capture')}
        images={images.map(({ url }) => ({ url }))}
      />
    );

  return (
    <RunCommandRender
      {...props}
      args={{ command: formatAuvCommand(args?.argv) }}
      pluginState={
        pluginState && {
          exitCode: pluginState.exitCode,
          isBackground: false,
          output: formatOutput(pluginState.output),
          // Says why a capture has no picture; the command itself succeeded.
          stderr: pluginState.stderr || pluginState.imageError,
          success: pluginState.exitCode === 0,
        }
      }
    />
  );
};
