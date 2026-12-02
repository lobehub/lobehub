'use client';

import { type BuiltinRenderProps } from '@lobechat/types';
import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { AlertTriangleIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { GetEnvironmentBuildLogsParams, GetEnvironmentBuildLogsState } from '../../../types';

const styles = stylex.create({
  empty: {
    paddingBlock: '12px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    fontSize: cssVar.fontSize,
    color: cssVar.colorTextDescription,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  failure: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    paddingBlock: '12px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorWarningBorder,
    borderRadius: cssVar.borderRadius,
    fontSize: cssVar.fontSize,
    color: cssVar.colorWarningText,
    backgroundColor: cssVar.colorWarningBg,
    backgroundImage: 'none',
  },
  pre: {
    overflow: 'auto',
    maxHeight: '320px',
    margin: 0,
    paddingBlock: '10px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: cssVar.fontSizeSM,
    lineHeight: 1.5,
    color: cssVar.colorText,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
});

const GetEnvironmentBuildLogs = memo<
  BuiltinRenderProps<GetEnvironmentBuildLogsParams, GetEnvironmentBuildLogsState, string>
>(({ pluginState, content }) => {
  const { t } = useTranslation('plugin');
  const logs = pluginState?.logs;

  if (logs) {
    if (logs.content && logs.content.length > 0) {
      return <pre {...stylex.props(styles.pre)}>{logs.content}</pre>;
    }

    return (
      <div {...stylex.props(styles.empty)}>
        {t('builtins.lobe-remote-device.render.buildLogsEmpty')}
      </div>
    );
  }

  if (typeof content === 'string' && content.length > 0) {
    return (
      <div {...stylex.props(styles.failure)}>
        <Icon icon={AlertTriangleIcon} size={14} />
        <span>{content}</span>
      </div>
    );
  }

  return null;
});

GetEnvironmentBuildLogs.displayName = 'GetEnvironmentBuildLogs';

export default GetEnvironmentBuildLogs;
