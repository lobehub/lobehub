'use client';

import { type BuiltinRenderProps } from '@lobechat/types';
import { Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { AlertTriangleIcon } from 'lucide-react';
import { memo } from 'react';

import type {
  GetEnvironmentBuildStatusParams,
  GetEnvironmentBuildStatusState,
} from '../../../types';

const styles = stylex.create({
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    width: '100%',
    paddingBlock: '10px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    fontSize: cssVar.fontSizeSM,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  error: {
    color: cssVar.colorErrorText,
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
  header: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontWeight: 500,
    color: cssVar.colorText,
  },
  meta: {
    color: cssVar.colorTextDescription,
  },
  step: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBlock: '4px',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: cssVar.colorBorderSecondary,
  },
});

const formatPhase = (phase?: string) =>
  phase ? phase.replace(/^ENV_BUILD_PHASE_/, '').toLowerCase() : '';

const GetEnvironmentBuildStatus = memo<
  BuiltinRenderProps<GetEnvironmentBuildStatusParams, GetEnvironmentBuildStatusState, string>
>(({ pluginState, content }) => {
  const build = pluginState?.build;

  if (build) {
    return (
      <Flexbox className={stylex.props(styles.card).className}>
        <div {...stylex.props(styles.header)}>
          <span>{build.id}</span>
          <span {...stylex.props(styles.meta)}>{formatPhase(build.phase)}</span>
        </div>
        {build.errorMessage && (
          <div {...stylex.props(styles.error)}>
            {build.failedStep ? `${build.failedStep}: ` : ''}
            {build.errorMessage}
          </div>
        )}
        {build.steps.length > 0 && (
          <div>
            {build.steps.map((step, index) => (
              <div key={`${step.name ?? 'step'}-${index}`} {...stylex.props(styles.step)}>
                <span>{step.name || `step-${index + 1}`}</span>
                <span {...stylex.props(styles.meta)}>
                  {step.status || (step.cached ? 'cached' : '')}
                </span>
              </div>
            ))}
          </div>
        )}
      </Flexbox>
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

GetEnvironmentBuildStatus.displayName = 'GetEnvironmentBuildStatus';

export default GetEnvironmentBuildStatus;
