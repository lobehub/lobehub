'use client';

import {
  TOOL_RESULT_FOLD_MAX_HEIGHT,
  ToolResult,
  ToolResultCode,
  ToolResultEmpty,
  ToolResultList,
  ToolResultRow,
  ToolResultSection,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps, InboundWebhookDeliveryItem } from '@lobechat/types';
import { Tag } from '@lobehub/ui';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';

import type { ListWebhookCallsArgs, ListWebhookCallsState } from '../../types';
import ToolError from '../components/ToolError';
import { getToolError } from '../toolError';

const STATUS_COLOR: Record<InboundWebhookDeliveryItem['status'], string | undefined> = {
  failed: 'error',
  ignored: undefined,
  pending: 'processing',
  processed: undefined,
};

/**
 * A webhook's recent calls in the words of its Webhook page: when, what became of it and
 * why. A row unfolds to the start of what the caller sent.
 */
const ListWebhookCallsRender = ({
  pluginError,
  pluginState,
}: BuiltinRenderProps<ListWebhookCallsArgs, ListWebhookCallsState>) => {
  const { t } = useTranslation('agent');
  const error = getToolError(pluginState, pluginError);
  const calls = pluginState?.calls;

  if (error)
    return (
      <ToolResult>
        <ToolResultSection>
          <ToolError error={error} />
        </ToolResultSection>
      </ToolResult>
    );
  if (!calls) return null;

  return (
    <ToolResult>
      {calls.length === 0 ? (
        <ToolResultEmpty>{t('webhook.deliveries.empty')}</ToolResultEmpty>
      ) : (
        <ToolResultList maxHeight={TOOL_RESULT_FOLD_MAX_HEIGHT}>
          {calls.map(({ id, payloadPurged, preview, reason, receivedAt, status, test }) => (
            <ToolResultRow
              key={id}
              title={dayjs(receivedAt).format('YYYY-MM-DD HH:mm:ss')}
              description={
                [
                  reason &&
                    status !== 'processed' &&
                    t(`webhook.deliveries.reason.${reason}` as any, {
                      defaultValue: t('webhook.deliveries.reason.unknown'),
                    }),
                  payloadPurged && t('webhook.deliveries.purged'),
                ]
                  .filter(Boolean)
                  .join(' · ') || undefined
              }
              detail={
                !payloadPurged &&
                preview && <ToolResultCode language={'json'}>{preview}</ToolResultCode>
              }
              tags={
                <>
                  <Tag color={STATUS_COLOR[status]}>{t(`webhook.deliveries.status.${status}`)}</Tag>
                  {test && <Tag>{t('webhook.deliveries.test')}</Tag>}
                </>
              }
            />
          ))}
        </ToolResultList>
      )}
    </ToolResult>
  );
};

ListWebhookCallsRender.displayName = 'ListWebhookCallsRender';

export default ListWebhookCallsRender;
