'use client';

import type { BuiltinInspectorProps } from '@lobechat/types';
import { cx } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { inspectorTextStyles, shinyTextStyles } from '@/styles';

import type { ReplaceDocumentContentArgs, ReplaceDocumentContentState } from '../../../types';
import { formatDocumentId, inspectorChipStyles } from '../_styles';

export const ReplaceDocumentContentInspector = memo<
  BuiltinInspectorProps<ReplaceDocumentContentArgs, ReplaceDocumentContentState>
>(({ args, partialArgs, pluginState, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const id = args?.id || partialArgs?.id;
  const content = args?.content || partialArgs?.content;
  const styles = inspectorChipStyles;

  if (isArgumentsStreaming && !id) {
    return (
      <div className={inspectorTextStyles.root}>
        <span className={shinyTextStyles.shinyText}>
          {t('builtins.lobe-agent-documents.apiName.replaceDocumentContent')}
        </span>
      </div>
    );
  }

  return (
    <div className={inspectorTextStyles.root} style={{ flexWrap: 'wrap', gap: 4 }}>
      <span className={cx((isArgumentsStreaming || isLoading) && shinyTextStyles.shinyText)}>
        {t('builtins.lobe-agent-documents.apiName.replaceDocumentContent')}
      </span>
      {pluginState?.title ? (
        <span className={styles.chip}>{pluginState.title}</span>
      ) : (
        id && <span className={styles.idChip}>{formatDocumentId(id)}</span>
      )}
      {typeof content === 'string' && content.length > 0 && (
        <>
          <span className={styles.separator}>·</span>
          <span className={styles.subdued}>
            {t('builtins.lobe-agent-documents.inspector.chars', { count: content.length })}
          </span>
        </>
      )}
    </div>
  );
});

ReplaceDocumentContentInspector.displayName = 'ReplaceDocumentContentInspector';

export default ReplaceDocumentContentInspector;
