'use client';

import type { BuiltinInspectorProps } from '@lobechat/types';
import { cx } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Check, X } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { highlightTextStyles, inspectorTextStyles, shinyTextStyles } from '@/styles';

import type { ImportSkillParams, ImportSkillState } from '../../../types';

const styles = stylex.create({ statusIcon: { marginBlockEnd: '-2px', marginInlineStart: '4px' } });

export const ImportSkillInspector = memo<
  BuiltinInspectorProps<ImportSkillParams, ImportSkillState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const url = args?.url || partialArgs?.url;
  const displayName = pluginState?.name || url;

  if (isArgumentsStreaming && !url) {
    return (
      <div className={inspectorTextStyles.root}>
        <span className={shinyTextStyles.shinyText}>
          {t('builtins.builtin-skill-store.apiName.importSkill')}
        </span>
      </div>
    );
  }

  const isSuccess = pluginState?.success;
  const hasResult = pluginState?.success !== undefined;

  return (
    <div className={inspectorTextStyles.root}>
      <span className={cx((isArgumentsStreaming || isLoading) && shinyTextStyles.shinyText)}>
        {t('builtins.builtin-skill-store.apiName.importSkill')}:{' '}
      </span>
      {displayName && <span className={highlightTextStyles.primary}>{displayName}</span>}
      {!isLoading &&
        hasResult &&
        (isSuccess ? (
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
        ))}
    </div>
  );
});

ImportSkillInspector.displayName = 'ImportSkillInspector';
