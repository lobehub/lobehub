'use client';

import {
  TOOL_RESULT_FOLD_MAX_HEIGHT,
  ToolResult,
  ToolResultEmpty,
  ToolResultList,
  ToolResultSection,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import type { ListWebhooksState } from '../../types';
import ManageLink from '../components/ManageLink';
import ToolError from '../components/ToolError';
import WebhookCard from '../components/WebhookCard';
import { getToolError } from '../toolError';

/** The agent's custom webhooks, a row each that unfolds to its URL, its task and, for its creator, a new key. */
const ListWebhooksRender = ({
  pluginError,
  pluginState,
}: BuiltinRenderProps<unknown, ListWebhooksState>) => {
  const { t } = useTranslation('plugin');
  const error = getToolError(pluginState, pluginError);
  const webhooks = pluginState?.webhooks;

  if (error)
    return (
      <ToolResult>
        <ToolResultSection>
          <ToolError error={error} />
        </ToolResultSection>
      </ToolResult>
    );
  if (!webhooks) return null;

  const agentId = webhooks.find((webhook) => webhook.agentId)?.agentId;

  return (
    <ToolResult>
      {webhooks.length === 0 && (
        <ToolResultEmpty>{t('builtins.builtin-webhook.render.listEmpty')}</ToolResultEmpty>
      )}
      {webhooks.length > 0 && (
        <ToolResultList maxHeight={TOOL_RESULT_FOLD_MAX_HEIGHT}>
          {webhooks.map((webhook) => (
            <WebhookCard fold keyAction={'new'} key={webhook.id} webhook={webhook} />
          ))}
        </ToolResultList>
      )}
      {agentId && (
        <ToolResultSection>
          <ManageLink agentId={agentId} />
        </ToolResultSection>
      )}
    </ToolResult>
  );
};

ListWebhooksRender.displayName = 'ListWebhooksRender';

export default ListWebhooksRender;
