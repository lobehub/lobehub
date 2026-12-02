'use client';

import type { BuiltinInspectorProps } from '@lobechat/types';
import { cx, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ScrollTextIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { inspectorTextStyles, shinyTextStyles } from '@/styles';

import type { GetEnvironmentBuildLogsParams, GetEnvironmentBuildLogsState } from '../../../types';

const styles = stylex.create({
  buildId: {
    overflow: 'hidden',
    maxWidth: '240px',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderRadius: cssVar.borderRadiusSM,
    fontWeight: 500,
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  icon: { flex: 'none' },
  root: { gap: '8px' },
});

export const GetEnvironmentBuildLogsInspector = memo<
  BuiltinInspectorProps<GetEnvironmentBuildLogsParams, GetEnvironmentBuildLogsState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');
  const isPending = isArgumentsStreaming || isLoading;
  const buildId = pluginState?.buildId || args?.buildId || partialArgs?.buildId || '';

  return (
    <div className={cx(stylex.props(styles.root).className, inspectorTextStyles.root)}>
      <Icon className={stylex.props(styles.icon).className} icon={ScrollTextIcon} size={14} />
      <span className={cx(isPending && shinyTextStyles.shinyText)}>
        {t('builtins.lobe-remote-device.apiName.getEnvironmentBuildLogs')}
      </span>
      {buildId && <span {...stylex.props(styles.buildId)}>{buildId}</span>}
    </div>
  );
});

GetEnvironmentBuildLogsInspector.displayName = 'GetEnvironmentBuildLogsInspector';
