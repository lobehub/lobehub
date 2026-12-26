'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import { getCommandFailure } from '@lobechat/shared-tool-ui/run-command';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { Github } from '@lobehub/icons';
import { memo } from 'react';

import { getGhSubcommand, type GithubRunCommandArgs, type GithubRunCommandState } from './utils';

const GithubRunCommandInspector = memo<
  BuiltinInspectorProps<GithubRunCommandArgs, GithubRunCommandState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState, result }) => {
  const command = args?.command || partialArgs?.command || '';
  const description = args?.description || partialArgs?.description || '';
  const subcommand = getGhSubcommand(command);
  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      code={!description}
      icon={<Github size="1em" />}
      subject={description || subcommand}
      title={'gh'}
      error={
        isArgumentsStreaming || isLoading
          ? undefined
          : getCommandFailure(pluginState, result?.error)
      }
    />
  );
});

GithubRunCommandInspector.displayName = 'GithubRunCommandInspector';

export default GithubRunCommandInspector;
