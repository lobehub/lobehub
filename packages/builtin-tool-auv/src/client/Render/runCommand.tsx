'use client';

import { RunCommandRender } from '@lobechat/shared-tool-ui/renders';
import { ToolResultImages } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import type { AuvCapturedImage } from '../../captureImages';
import { formatAuvCommand } from '../../commands';
import type { AuvRunCommandParams } from '../../types';

interface AuvRunCommandState {
  exitCode?: number;
  /** Set for a capture command: the picture it took. */
  images?: AuvCapturedImage[];
  output?: unknown;
  stderr?: string;
}

const formatOutput = (output: unknown): string => {
  if (output === undefined || output === null) return '';
  return typeof output === 'string' ? output : JSON.stringify(output, null, 2);
};

/** A capture shows the picture it took, any other action its command and output. */
export const AuvRunCommandRender = ({
  args,
  pluginState,
  ...props
}: BuiltinRenderProps<Partial<AuvRunCommandParams>, AuvRunCommandState>) => {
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
          stderr: pluginState.stderr,
          success: pluginState.exitCode === 0,
        }
      }
    />
  );
};
