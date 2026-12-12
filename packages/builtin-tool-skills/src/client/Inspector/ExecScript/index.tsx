'use client';

import { type BuiltinInspectorProps } from '@lobechat/types';
import { cx, Spin } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Check, X } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { highlightTextStyles, inspectorTextStyles, shinyTextStyles } from '@/styles';

import type { ExecScriptParams, ExecScriptState } from '../../../types';

const styles = stylex.create({ statusIcon: { marginBlockEnd: '-2px', marginInlineStart: '4px' } });

export const ExecScriptInspector = memo<BuiltinInspectorProps<ExecScriptParams, ExecScriptState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');

    // Show description if available, otherwise show command
    const description = args?.description || partialArgs?.description || args?.command || '';

    if (isArgumentsStreaming) {
      if (!description)
        return (
          <div className={inspectorTextStyles.root}>
            <span className={shinyTextStyles.shinyText}>
              {t('builtins.builtin-skills.apiName.execScript')}
            </span>
          </div>
        );

      return (
        <div className={inspectorTextStyles.root}>
          <span className={shinyTextStyles.shinyText}>
            {t('builtins.builtin-skills.apiName.execScript')}:{' '}
          </span>
          <span className={highlightTextStyles.primary}>{description}</span>
        </div>
      );
    }

    const isSuccess = pluginState?.success;
    // A command that outlived the shell's observation window has no exitCode
    // yet and reports `success: true` for the model loop (still running ≠
    // failed) — but the UI must not show a completed checkmark while the
    // command is in fact still executing (pollable via shellId).
    const isStillRunning = pluginState?.exitCode === undefined && !!pluginState?.shellId;

    return (
      <div className={inspectorTextStyles.root}>
        <span style={{ marginInlineStart: 2 }}>
          <span className={cx(isLoading && shinyTextStyles.shinyText)}>
            {t('builtins.builtin-skills.apiName.execScript')}:{' '}
          </span>
          {description && <span className={highlightTextStyles.primary}>{description}</span>}
          {isLoading ? null : isStillRunning ? (
            <Spin className={stylex.props(styles.statusIcon).className} size="small" />
          ) : pluginState?.success !== undefined ? (
            isSuccess ? (
              <Check
                className={stylex.props(styles.statusIcon).className}
                color={cssVar.colorSuccess}
                size="1em"
              />
            ) : (
              <X
                className={stylex.props(styles.statusIcon).className}
                color={cssVar.colorError}
                size="1em"
              />
            )
          ) : null}
        </span>
      </div>
    );
  },
);

ExecScriptInspector.displayName = 'ExecScriptInspector';
