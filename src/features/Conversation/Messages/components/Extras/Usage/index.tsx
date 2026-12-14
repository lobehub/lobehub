import { HETEROGENEOUS_TYPE_LABELS, isExternalAgentType } from '@lobechat/heterogeneous-agents';
import type { ModelPerformance, ModelUsage } from '@lobechat/types';
import {
  isServerDefaultHeterogeneousReportedModel,
  unwrapServerDefaultHeterogeneousModel,
} from '@lobechat/types';
import { formatUsd } from '@lobechat/utils';
import { Center, Flexbox, Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import { CoinsIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ModelIcon } from '@/components/LobeIcons';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { formatNumber } from '@/utils/format';

import { contextSelectors, useConversationStore } from '../../../../store';
import TokenDetail from './UsageDetail';
import { canShowUsageCost } from './UsageDetail/cost';
import { usageModelVars } from './vars.stylex';

export const styles = stylex.create({
  container: {
    minWidth: 0,
    maxWidth: '100%',
    fontSize: '12px',
    color: cssVar.colorTextQuaternary,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  model: {
    overflow: 'hidden',
    display: 'flex',
    flexShrink: 1,
    gap: usageModelVars.iconGap,
    alignItems: 'center',
    minWidth: 0,
  },
  modelIcon: {
    display: 'flex',
    flexShrink: 0,
    justifyContent: 'center',
    width: usageModelVars.iconSlot,
  },
  modelName: {
    overflow: 'hidden',
    minWidth: 0,
    textOverflow: 'ellipsis',
  },
  stat: {
    flexShrink: 0,
  },
});

// Cheap messages don't need a cost callout — only surface it once it's
// expensive enough to matter.
const MIN_DISPLAY_COST = 0.2;

interface UsageProps {
  model: string;
  performance?: ModelPerformance;
  provider: string;
  usage?: ModelUsage;
}

const Usage = memo<UsageProps>(({ model, usage, performance, provider }) => {
  const { t } = useTranslation('chat');
  const conversationAgentId = useConversationStore(contextSelectors.agentId);
  const serverDefaultConfiguredModel = useAgentStore((s) => {
    if (!conversationAgentId) return undefined;
    const apiConfig =
      agentByIdSelectors.getAgencyConfigById(conversationAgentId)(s)?.heterogeneousProvider
        ?.apiConfig;
    return apiConfig?.source === 'server-default' ? apiConfig.model : undefined;
  });
  // Credit mode already expresses cost in credits — showing USD alongside would conflict.
  const isShowCredit = useGlobalStore(systemStatusSelectors.isShowCredit);
  const displayModel =
    unwrapServerDefaultHeterogeneousModel(model, serverDefaultConfiguredModel) ?? model;
  const modelCard = useAiInfraStore((s) => {
    const exact = aiModelSelectors.getModelCard(displayModel, provider)(s);
    if (exact || !serverDefaultConfiguredModel) return exact;
    // Older server-default messages kept provider as the CLI type (`claude-code` /
    // `codex`), so the catalog card lives under the relay provider id.
    return (
      s.enabledAiModels?.find((item) => item.id === displayModel) ||
      s.builtinAiModelList.find((item) => item.id === displayModel)
    );
  });
  const displayProvider = modelCard?.providerId ?? provider;
  const hideCost = !canShowUsageCost({
    provider: displayProvider,
    serverDefault: isServerDefaultHeterogeneousReportedModel(model),
  });

  // Only remote platform agents (openclaw, hermes) replace the model name with
  // the brand label — they don't expose a real model id. Local CLI agents
  // (claude-code, codex) report their actual model on `turn_metadata` and
  // should keep showing it. Server-default bindings report `lobehub/${id}`
  // (or the legacy `lobehub-default` alias); unwrap to the catalog id so this
  // footer matches what the user selected.
  const heteroName =
    provider && isExternalAgentType(provider) ? HETEROGENEOUS_TYPE_LABELS[provider] : undefined;

  return (
    // Every usage stat stays in one start-aligned row, so the footer reads the same
    // whatever width its host gives it. Only the model name yields when space runs out.
    <Flexbox
      horizontal
      align={'center'}
      className={stylex.props(styles.container).className}
      gap={6}
    >
      <div {...stylex.props(styles.model)}>
        {heteroName ? (
          <span {...stylex.props(styles.modelName)}>{heteroName}</span>
        ) : (
          <>
            <span {...stylex.props(styles.modelIcon)}>
              <ModelIcon model={displayModel} type={'mono'} />
            </span>
            <span {...stylex.props(styles.modelName)}>
              {modelCard?.displayName || displayModel}
            </span>
          </>
        )}
      </div>
      {/* A spelled-out "tok/s" unit rather than an icon: at 12px a gauge glyph is
          indistinguishable from the neighbouring coin, so the reader can't tell what
          the number measures. TTFT rides in the hover instead of taking a second
          inline slot — it's a diagnostic, not an at-a-glance metric. */}
      {!!performance?.tps && (
        <>
          <span {...stylex.props(styles.stat)}>·</span>
          <Tooltip
            title={
              <Flexbox gap={6}>
                <span>{t('messages.tokenDetails.speed.tps.tooltip')}</span>
                {!!performance.ttft && (
                  <Flexbox horizontal gap={12} justify={'space-between'}>
                    <span>{t('messages.tokenDetails.speed.ttft.title')}</span>
                    <span>{formatNumber(performance.ttft / 1000, 2)}s</span>
                  </Flexbox>
                )}
              </Flexbox>
            }
          >
            <Center horizontal className={stylex.props(styles.stat).className} gap={4}>
              <span>{formatNumber(performance.tps, 1)}</span>
              <span>{t('messages.tokenDetails.speed.tps.title')}</span>
            </Center>
          </Tooltip>
        </>
      )}
      {!!usage?.totalTokens && (
        <>
          <span {...stylex.props(styles.stat)}>·</span>
          <div {...stylex.props(styles.stat)}>
            <TokenDetail
              hideCost={hideCost}
              model={displayModel}
              performance={performance}
              provider={displayProvider}
              usage={usage}
            />
          </div>
        </>
      )}
      {/* CLI subscription credits (e.g. Qoder) — the CLI reports these instead
          of token counts, so without them the footer would show no usage at
          all. Not LobeHub 积分 and not USD, hence the separate label. */}
      {!!usage?.credits && (
        <>
          <span {...stylex.props(styles.stat)}>·</span>
          <Tooltip title={t('messages.tokenDetails.cliCredits.tooltip')}>
            <Center horizontal className={stylex.props(styles.stat).className} gap={2}>
              <Icon icon={CoinsIcon} />
              {t('messages.tokenDetails.cliCredits.title', {
                value: formatNumber(usage.credits, 2),
              })}
            </Center>
          </Tooltip>
        </>
      )}
      {/* The `$` already says what the number is, so no coin icon beside it */}
      {!isShowCredit && !hideCost && !!usage?.cost && usage.cost >= MIN_DISPLAY_COST && (
        <>
          <span {...stylex.props(styles.stat)}>·</span>
          <span {...stylex.props(styles.stat)}>{formatUsd(usage.cost)}</span>
        </>
      )}
    </Flexbox>
  );
}, isEqual);

export default Usage;
