import { MCP_CONTINUATION_CONTROL } from '@lobechat/mcp-elicitation/types';
import { Alert, Button, Flexbox, Text } from '@lobehub/ui';
import type { ElicitResult } from '@modelcontextprotocol/client';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCacheScope } from '@/libs/swr/useCacheScope';
import { mcpElicitationService, type PendingMcpElicitation } from '@/services/mcpElicitation';
import { useChatStore } from '@/store/chat';

import { useConversationResourceAccess } from '../hooks/useConversationResourceAccess';
import { useFetchMcpElicitations } from '../hooks/useFetchMcpElicitations';
import { useConversationStore } from '../store';
import { revalidatePendingMcpInputs } from '../store/mcpProjection';
import { McpRequestForm } from './McpRequestForm';

export function McpElicitationForm({ pending }: { pending: PendingMcpElicitation }) {
  return <McpElicitationBatch key={pending.batchId} pending={pending} />;
}
function McpElicitationBatch({ pending }: { pending: PendingMcpElicitation }) {
  const { t } = useTranslation('plugin');
  const scope = useCacheScope();
  const context = useConversationStore((s) => s.context);
  const refreshMessages = useChatStore((s) => s.refreshMessages);
  const { canUseResource } = useConversationResourceAccess();
  const [responses, setResponses] = useState<Record<string, ElicitResult>>({});
  const [requestIndex, setRequestIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [resolutionRequestId] = useState(() => crypto.randomUUID());
  const requests = Object.entries(pending.requests);
  const current = requests[requestIndex];

  const resolve = async (response?: ElicitResult) => {
    if (busy || pending.resolving || !canUseResource) return;
    let collected =
      current && response
        ? { ...responses, [current[0]]: response }
        : { ...responses, [MCP_CONTINUATION_CONTROL]: response ?? { action: 'accept' as const } };
    if (response?.action === 'cancel')
      for (const [id] of requests)
        if (!Object.hasOwn(collected, id)) collected = { ...collected, [id]: { action: 'cancel' } };
    if (response?.action !== 'cancel' && requestIndex + 1 < requests.length) {
      setResponses(collected);
      setRequestIndex(requestIndex + 1);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await mcpElicitationService.resolve(pending.id, resolutionRequestId, collected);
      await Promise.all([
        context.topicId
          ? revalidatePendingMcpInputs({
              scope,
              topicId: context.topicId,
              threadId: context.threadId,
            })
          : undefined,
        refreshMessages(context),
      ]);
    } catch (cause) {
      console.error('MCP input submission failed', cause);
      setError(t('mcpElicitation.submitError'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Flexbox gap={16} padding={16}>
      <Flexbox gap={4}>
        <Text weight={600}>
          {t('mcpElicitation.title', { server: pending.serverName ?? pending.identifier })}
        </Text>
        <Text type="secondary">
          {pending.identifier} · {pending.apiName}
        </Text>
        {requests.length > 1 && (
          <Text type="secondary">
            {t('mcpElicitation.progress', { current: requestIndex + 1, total: requests.length })}
          </Text>
        )}
        <Text type="secondary">
          {t('mcpElicitation.deadline', { time: new Date(pending.deadline).toLocaleTimeString() })}
        </Text>
      </Flexbox>
      {error && <Alert showIcon title={error} type="error" />}
      {pending.resolving && <Text>{t('mcpElicitation.resolving')}</Text>}
      {current ? (
        <McpRequestForm
          disabled={busy || pending.resolving || !canUseResource}
          key={`${pending.batchId}:${current[0]}`}
          nextRequest={requestIndex + 1 < requests.length}
          request={current[1]}
          onResponse={resolve}
        />
      ) : (
        <Flexbox gap={12}>
          <Text>{t('mcpElicitation.waiting')}</Text>
          <Button
            disabled={busy || pending.resolving || !canUseResource}
            loading={busy}
            variant="primary"
            onClick={() => resolve()}
          >
            {t('mcpElicitation.retry')}
          </Button>
          <Button
            disabled={busy || pending.resolving || !canUseResource}
            onClick={() => resolve({ action: 'cancel' })}
          >
            {t('mcpElicitation.cancel')}
          </Button>
        </Flexbox>
      )}
    </Flexbox>
  );
}

export function McpElicitationConnectionError() {
  const { t } = useTranslation('plugin');
  const { error } = useFetchMcpElicitations();
  return error ? <Alert showIcon title={t('mcpElicitation.readError')} type="error" /> : null;
}
