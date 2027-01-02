import {
  Button,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- Highlighter has no slot for the <pre> it renders
  createStaticStyles,
  Flexbox,
  Highlighter,
  Spin,
  Text,
} from '@lobehub/ui';
import { Ban, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { densityVars } from '@/styles/densityVars';

import GuideActions from '../GuideActions';
import GuideShell from '../GuideShell';
import type { HeterogeneousAgentGuideStateProps } from '../types';

const fallback = createStaticStyles(({ css }) => ({
  errorDetails: css`
    && pre {
      padding: ${densityVars.contentGap};
    }
  `,
}));

const OverloadedState = ({
  autoRetry,
  config,
  error,
  onRetry,
  variant,
}: HeterogeneousAgentGuideStateProps) => {
  const { t } = useTranslation('chat');
  const rawErrorDetails = error?.stderr || error?.message;
  // Dropped connections share this card for the auto-retry contract, but the
  // cause is the local network or proxy, not a busy provider — say so.
  const isNetworkDrop = error?.details?.kind === 'network_drop';
  const name = config.title;
  const title = isNetworkDrop
    ? t('cliOverloadedGuide.network.title', { name })
    : t('cliOverloadedGuide.title', { name });
  const autoRetryTitle = isNetworkDrop
    ? t('cliOverloadedGuide.network.autoRetry.title', { name })
    : t('cliOverloadedGuide.autoRetry.title', { name });

  // Auto-retry pending: a lightweight progress card. Keep it compact — the
  // countdown is folded into the description line and the raw error details are
  // hidden (they stay on the manual/exhausted card below, where the user is
  // actually stuck and may want to copy them).
  if (autoRetry) {
    return (
      <GuideShell
        compact
        icon={<Spin size="small" />}
        title={autoRetryTitle}
        variant={variant}
        actions={
          <Flexbox horizontal gap={8} justify="flex-end" style={{ flexWrap: 'wrap' }}>
            <Button
              icon={<Ban size="1em" />}
              size="small"
              variant="ghost"
              onClick={autoRetry.onCancel}
            >
              {t('cliOverloadedGuide.autoRetry.actions.cancel')}
            </Button>
            <Button icon={<RotateCcw size="1em" />} size="small" onClick={autoRetry.onRetryNow}>
              {t('cliOverloadedGuide.autoRetry.actions.retryNow')}
            </Button>
          </Flexbox>
        }
        headerDescription={
          <Text style={{ fontSize: 12 }} type="secondary">
            {t(
              isNetworkDrop
                ? 'cliOverloadedGuide.network.autoRetry.status'
                : 'cliOverloadedGuide.autoRetry.status',
              {
                attempt: autoRetry.attempt,
                max: autoRetry.maxAttempts,
                seconds: autoRetry.secondsLeft,
              },
            )}
          </Text>
        }
      />
    );
  }

  return (
    <GuideShell
      icon={<config.icon size={24} />}
      title={title}
      variant={variant}
      actions={
        <GuideActions retryLabel={t('cliOverloadedGuide.actions.retry')} onRetry={onRetry} />
      }
      headerDescription={
        <Text type="secondary">
          {isNetworkDrop
            ? t('cliOverloadedGuide.network.desc', { name })
            : t('cliOverloadedGuide.desc', { name })}
        </Text>
      }
    >
      <Text style={{ fontSize: 12 }} type="secondary">
        {isNetworkDrop
          ? t('cliOverloadedGuide.network.retryHint')
          : t('cliOverloadedGuide.retryHint')}
      </Text>

      {rawErrorDetails && (
        <Flexbox gap={6}>
          <Text strong style={{ fontSize: 12 }}>
            {t('cliOverloadedGuide.errorDetails')}
          </Text>
          <Highlighter
            wrap
            actionIconSize={'small'}
            classNames={{ content: fallback.errorDetails }}
            language={'log'}
            style={{ maxHeight: 200, overflow: 'auto' }}
            variant={'outlined'}
          >
            {rawErrorDetails}
          </Highlighter>
        </Flexbox>
      )}
    </GuideShell>
  );
};

export default OverloadedState;
