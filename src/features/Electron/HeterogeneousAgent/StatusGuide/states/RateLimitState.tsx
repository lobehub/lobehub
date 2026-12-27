import { readHeterogeneousErrorContext } from '@lobechat/heterogeneous-agents/errors';
import { Button, Flexbox, Text } from '@lobehub/ui';
import { CalendarClock, Forward, RotateCcw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import GuideActions from '../GuideActions';
import GuideShell from '../GuideShell';
import type { HeterogeneousAgentGuideStateProps } from '../types';
import { formatResetAt } from './formatResetAt';

const RateLimitState = ({
  config,
  error,
  onOpenSystemTools,
  onRetry,
  onHandoff,
  schedule,
  switchAccountAction,
  upgradeAction,
  variant,
}: HeterogeneousAgentGuideStateProps) => {
  const { t, i18n } = useTranslation('chat');
  const [collapsed, setCollapsed] = useState(false);
  const quotaContext = readHeterogeneousErrorContext({
    type: 'HeteroAgentRuntimeError',
    body: error,
  });
  const dateLocale = i18n.resolvedLanguage || i18n.language || undefined;
  // Prefer the persisted scheduled reset time so the "已安排" copy stays stable
  // even if the live error payload is missing it on reload.
  const effectiveResetsAt = schedule?.resetsAt ?? quotaContext?.resetsAt;
  // Always show the viewer's local time: the CLI message names the timezone of
  // the machine it ran on, which is UTC for cloud sandboxes.
  const formattedResetAt = useMemo(
    () => formatResetAt(effectiveResetsAt, dateLocale),
    [dateLocale, effectiveResetsAt],
  );
  const rateLimitTypeLabel = useMemo(() => {
    const rateLimitType = quotaContext?.rateLimitType;
    if (!rateLimitType) return;

    if (rateLimitType === 'seven_day') {
      return t('cliRateLimitGuide.limitTypes.weekCycle');
    }

    if (rateLimitType === 'five_hour') {
      return t('cliRateLimitGuide.limitTypes.fiveHourCycle');
    }

    return rateLimitType.replaceAll('_', ' ');
  }, [quotaContext?.rateLimitType, t]);
  // The "~X h Y m" duration string, reused both for the header hint and the
  // scheduling action/label copy.
  const relativeDuration = useMemo(() => {
    if (!effectiveResetsAt) return;

    const diffMs = Math.max(0, effectiveResetsAt * 1000 - Date.now());
    const totalMinutes = Math.floor(diffMs / 60_000);
    if (totalMinutes <= 0) return;

    const days = Math.floor(totalMinutes / (24 * 60));
    const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
    const minutes = totalMinutes % 60;
    const parts: string[] = [];

    if (days > 0) parts.push(t('cliRateLimitGuide.relative.day', { count: days }));
    if (hours > 0) parts.push(t('cliRateLimitGuide.relative.hour', { count: hours }));
    if (minutes > 0 && parts.length < 2) {
      parts.push(t('cliRateLimitGuide.relative.minute', { count: minutes }));
    }

    return parts.length > 0 ? parts.slice(0, 2).join(' ') : undefined;
  }, [effectiveResetsAt, t]);
  const relativeResetText = useMemo(() => {
    if (!effectiveResetsAt) return;
    if (!relativeDuration) return t('cliRateLimitGuide.relative.soon');
    return t('cliRateLimitGuide.resetInApprox', { duration: relativeDuration });
  }, [effectiveResetsAt, relativeDuration, t]);

  // Continuing on another account, where one is offered, comes before handing the topic off.
  const continueAction = useMemo(
    () =>
      switchAccountAction ??
      (onHandoff && (
        <Button icon={<Forward size="1em" />} size="small" onClick={onHandoff}>
          {t('cliRateLimitGuide.actions.handoff')}
        </Button>
      )),
    [onHandoff, switchAccountAction, t],
  );

  const scheduleActions = useMemo(() => {
    if (!schedule) return;

    // Once scheduled, the quota is still exhausted until the reset, so an
    // immediate retry would just hit the limit again. Retrying early stays
    // available after cancelling, which restores the unscheduled actions.
    if (schedule.isScheduled) {
      return (
        <Flexbox horizontal gap={8} justify="flex-end" style={{ flexWrap: 'wrap' }}>
          {upgradeAction}
          <Button size="small" onClick={schedule.onCancel}>
            {t('cliRateLimitGuide.schedule.cancel')}
          </Button>
          {continueAction}
        </Flexbox>
      );
    }

    return (
      <Flexbox horizontal gap={8} justify="flex-end" style={{ flexWrap: 'wrap' }}>
        {upgradeAction}
        {onRetry && (
          <Button icon={<RotateCcw size="1em" />} size="small" variant="ghost" onClick={onRetry}>
            {t('cliRateLimitGuide.schedule.retryNow')}
          </Button>
        )}
        <Button icon={<CalendarClock size="1em" />} size="small" onClick={schedule.onSchedule}>
          {relativeDuration
            ? t('cliRateLimitGuide.schedule.continueAfter', { duration: relativeDuration })
            : t('cliRateLimitGuide.schedule.continueAfterReset')}
        </Button>
        {continueAction}
      </Flexbox>
    );
  }, [continueAction, onRetry, relativeDuration, schedule, t, upgradeAction]);

  const isScheduled = Boolean(schedule?.isScheduled);
  const title = isScheduled
    ? relativeDuration
      ? t('cliRateLimitGuide.schedule.titleForApprox', {
          duration: relativeDuration,
          name: config.title,
        })
      : t('cliRateLimitGuide.schedule.titleAfterReset', { name: config.title })
    : t('cliRateLimitGuide.title', { name: config.title });
  const guideActions = (
    <GuideActions
      openSystemToolsLabel={onRetry ? undefined : t('cliRateLimitGuide.actions.openSystemTools')}
      retryLabel={t('cliRateLimitGuide.actions.retry')}
      onOpenSystemTools={onRetry ? undefined : onOpenSystemTools}
      onRetry={onRetry}
    />
  );
  const recoveryActions =
    scheduleActions ??
    (upgradeAction ? (
      <Flexbox horizontal gap={8} justify="flex-end" style={{ flexWrap: 'wrap' }}>
        {upgradeAction}
        {guideActions}
      </Flexbox>
    ) : (
      guideActions
    ));

  return (
    <GuideShell
      compact={collapsed}
      dismissLabel={t('cliRateLimitGuide.actions.collapse')}
      icon={<config.icon size={24} />}
      title={title}
      variant={variant}
      actions={
        collapsed ? (
          <Flexbox horizontal gap={8} style={{ flexWrap: 'wrap' }}>
            {recoveryActions}
            <Button size="small" variant="ghost" onClick={() => setCollapsed(false)}>
              {t('cliRateLimitGuide.actions.showDetails')}
            </Button>
          </Flexbox>
        ) : (
          recoveryActions
        )
      }
      headerDescription={
        !collapsed &&
        !isScheduled && (
          <Text type="secondary">
            {t(
              rateLimitTypeLabel
                ? 'cliRateLimitGuide.afterResetWithLimitType'
                : 'cliRateLimitGuide.afterReset',
              {
                limitType: rateLimitTypeLabel,
                resetAt: formattedResetAt ?? t('cliRateLimitGuide.resetUnknown'),
              },
            )}
          </Text>
        )
      }
      onDismiss={collapsed ? undefined : () => setCollapsed(true)}
    >
      {!collapsed && (
        <Flexbox gap={8}>
          {formattedResetAt && (
            <Flexbox horizontal gap={8} style={{ alignItems: 'baseline' }}>
              <Text strong style={{ fontSize: 12 }}>
                {t('cliRateLimitGuide.resetAt')}
              </Text>
              <Flexbox
                horizontal
                gap={8}
                style={{ alignItems: 'baseline', flexWrap: 'nowrap', whiteSpace: 'nowrap' }}
              >
                <Text>{formattedResetAt}</Text>
                {relativeResetText && (
                  <Text style={{ fontSize: 12, whiteSpace: 'nowrap' }} type="secondary">
                    {relativeResetText}
                  </Text>
                )}
              </Flexbox>
            </Flexbox>
          )}

          {rateLimitTypeLabel && (
            <Flexbox horizontal align="center" gap={8}>
              <Text strong style={{ fontSize: 12 }}>
                {t('cliRateLimitGuide.limitType')}
              </Text>
              <Text>{rateLimitTypeLabel}</Text>
            </Flexbox>
          )}
        </Flexbox>
      )}
    </GuideShell>
  );
};

export default RateLimitState;
