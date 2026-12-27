'use client';

import { HeterogeneousAgentSessionErrorCode } from '@lobechat/electron-client-ipc';
import { memo } from 'react';

import { resolveHeterogeneousAgentGuideConfig } from './config';
import AuthRequiredState from './states/AuthRequiredState';
import CliDetectionTimeoutState from './states/CliDetectionTimeoutState';
import CliInstallState from './states/CliInstallState';
import OverloadedState from './states/OverloadedState';
import RateLimitState from './states/RateLimitState';
import WorkingDirectoryState from './states/WorkingDirectoryState';
import type { HeterogeneousAgentStatusGuideProps } from './types';

const HeterogeneousAgentStatusGuide = memo<HeterogeneousAgentStatusGuideProps>(
  ({
    agentType = 'codex',
    autoRetry,
    error,
    onDismiss,
    onOpenSystemTools,
    onRetry,
    onHandoff,
    schedule,
    switchAccountAction,
    upgradeAction,
    variant = 'inline',
    workingDirectoryReset,
  }) => {
    const config = resolveHeterogeneousAgentGuideConfig({
      agentType,
      errorAgentType: error?.agentType,
    });
    const stateProps = {
      autoRetry,
      config,
      error,
      onDismiss,
      onOpenSystemTools,
      onRetry,
      onHandoff,
      schedule,
      switchAccountAction,
      upgradeAction,
      variant,
      workingDirectoryReset,
    };

    switch (error?.code) {
      case HeterogeneousAgentSessionErrorCode.AuthRequired: {
        return <AuthRequiredState {...stateProps} />;
      }

      case HeterogeneousAgentSessionErrorCode.CliDetectionTimeout: {
        return <CliDetectionTimeoutState {...stateProps} />;
      }

      case HeterogeneousAgentSessionErrorCode.RateLimit: {
        return <RateLimitState {...stateProps} />;
      }

      case HeterogeneousAgentSessionErrorCode.Overloaded: {
        return <OverloadedState {...stateProps} />;
      }

      case HeterogeneousAgentSessionErrorCode.WorkingDirectoryNotFound: {
        return <WorkingDirectoryState {...stateProps} />;
      }

      default: {
        return <CliInstallState {...stateProps} />;
      }
    }
  },
);

HeterogeneousAgentStatusGuide.displayName = 'HeterogeneousAgentStatusGuide';

export default HeterogeneousAgentStatusGuide;
