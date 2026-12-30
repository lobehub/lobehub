'use client';

import { Center, Empty, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { WebhookIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import NotFound from '@/components/404';
import AsyncBoundary from '@/components/AsyncBoundary';
import { createSurfaceSkeleton } from '@/components/Skeleton/Surface';
import { useAgentWebhooks } from '@/features/AgentWebhook/useAgentWebhooks';
import WebhookList from '@/features/AgentWebhook/WebhookList';
import { resolveAutomationsGate } from '@/features/Automations/gate';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { densityTokens } from '@/styles/density.stylex';

const PageSkeleton = createSurfaceSkeleton('list');

const styles = stylex.create({
  // Same surface as the automation list: one frame, the table flush inside it.
  container: {
    overflow: 'hidden',
    paddingBlock: densityTokens['--lobe-density-card-padding'],
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  header: {
    paddingBlockEnd: densityTokens['--lobe-density-card-padding'],
    paddingInline: '24px',
  },
});

/**
 * Every agent's custom webhooks in the active scope, shared by personal and workspace settings.
 * One table row each, managed as on its agent's page; a webhook belongs to an agent, so creating one
 * starts from that agent (Agent Profile → Webhook).
 */
const Webhooks = () => {
  // The `agent` namespace holds the webhook card copy and loads lazily.
  const { t, ready } = useTranslation(['setting', 'agent']);
  const gate = useServerConfigStore((s) =>
    resolveAutomationsGate({
      enableWebhook: serverConfigSelectors.enableWebhook(s),
      serverConfigInit: s.serverConfigInit,
    }),
  );
  const { data, error, isLoading, reload, removeRow, replaceRow } = useAgentWebhooks();
  const rows = data ?? [];

  if (gate === 'loading' || !ready) return <PageSkeleton />;
  if (gate === 'notFound') return <NotFound />;

  return (
    <div {...stylex.props(styles.container)}>
      <div {...stylex.props(styles.header)}>
        <Text style={{ fontSize: 13 }} type={'secondary'}>
          {t('webhooks.desc')}
        </Text>
      </div>
      <AsyncBoundary
        data={data}
        error={error}
        errorVariant={'block'}
        isEmpty={rows.length === 0}
        isLoading={isLoading}
        loading={<WebhookList loading onChange={replaceRow} onRemoved={removeRow} />}
        empty={
          <Center height={240} width={'100%'}>
            <Empty
              description={t('webhooks.empty.desc')}
              descriptionProps={{ style: { maxWidth: '48ch' } }}
              icon={WebhookIcon}
              title={t('webhooks.empty.title')}
            />
          </Center>
        }
        onRetry={() => void reload()}
      >
        <WebhookList dataSource={rows} onChange={replaceRow} onRemoved={removeRow} />
      </AsyncBoundary>
    </div>
  );
};

export default Webhooks;
