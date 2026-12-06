'use client';

import type { BuiltinInspectorProps } from '@lobechat/types';
import { cx, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ActivityIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { inspectorTextStyles, shinyTextStyles } from '@/styles';

import type {
  GetEnvironmentBuildStatusParams,
  GetEnvironmentBuildStatusState,
} from '../../../types';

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
  phase: {
    display: 'inline-flex',
    alignItems: 'center',
    height: '20px',
    fontSize: cssVar.fontSizeSM,
    lineHeight: '20px',
    color: cssVar.colorTextDescription,
  },
  root: { gap: '8px' },
});

const formatPhase = (phase?: string) =>
  phase ? phase.replace(/^ENV_BUILD_PHASE_/, '').toLowerCase() : '';

export const GetEnvironmentBuildStatusInspector = memo<
  BuiltinInspectorProps<GetEnvironmentBuildStatusParams, GetEnvironmentBuildStatusState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');
  const isPending = isArgumentsStreaming || isLoading;
  const buildId = pluginState?.build?.id || args?.buildId || partialArgs?.buildId || '';
  const phaseLabel = formatPhase(pluginState?.build?.phase);

  return (
    <div className={cx(stylex.props(styles.root).className, inspectorTextStyles.root)}>
      <Icon className={stylex.props(styles.icon).className} icon={ActivityIcon} size={14} />
      <span className={cx(isPending && shinyTextStyles.shinyText)}>
        {t('builtins.lobe-remote-device.apiName.getEnvironmentBuildStatus')}
      </span>
      {buildId && <span {...stylex.props(styles.buildId)}>{buildId}</span>}
      {!isPending && phaseLabel && <span {...stylex.props(styles.phase)}>{phaseLabel}</span>}
    </div>
  );
});

GetEnvironmentBuildStatusInspector.displayName = 'GetEnvironmentBuildStatusInspector';
