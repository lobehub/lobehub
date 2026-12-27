'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import { getCommandFailure } from '@lobechat/shared-tool-ui/run-command';
import { type BuiltinInspectorProps } from '@lobechat/types';
import { Spin } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ExecScriptParams, ExecScriptState } from '../../../types';

export const ExecScriptInspector = memo<BuiltinInspectorProps<ExecScriptParams, ExecScriptState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState, result }) => {
    const { t } = useTranslation('plugin');

    const description = args?.description || partialArgs?.description;

    const active = isArgumentsStreaming || isLoading;
    // A command that outlived the shell's observation window has no exitCode
    // yet and reports `success: true` for the model loop (still running ≠
    // failed). The leading tick only means the call was delivered, so the row
    // keeps spinning while the command does (pollable via shellId).
    const isStillRunning = !active && pluginState?.exitCode === undefined && !!pluginState?.shellId;

    return (
      <InspectorRow
        active={active}
        code={!description}
        error={active || isStillRunning ? undefined : getCommandFailure(pluginState, result?.error)}
        meta={isStillRunning && <Spin size="small" />}
        subject={description || args?.command}
        title={t('builtins.builtin-skills.apiName.execScript')}
      />
    );
  },
);

ExecScriptInspector.displayName = 'ExecScriptInspector';
