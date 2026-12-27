'use client';

import { ToolResult, ToolResultSection } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';

import { WebhookApiName, type WebhookState } from '../../types';
import ManageLink from '../components/ManageLink';
import ToolError from '../components/ToolError';
import WebhookCard from '../components/WebhookCard';
import { getToolError } from '../toolError';

/**
 * The webhook a call created or changed. Right after creating one, this is where the
 * user issues its first key: the agent never sees it.
 */
const WebhookResultRender = ({
  apiName,
  pluginError,
  pluginState,
}: BuiltinRenderProps<unknown, WebhookState>) => {
  const error = getToolError(pluginState, pluginError);
  const webhook = pluginState?.webhook;
  if (!error && !webhook) return null;

  return (
    <ToolResult>
      {error ? (
        <ToolResultSection>
          <ToolError error={error} />
        </ToolResultSection>
      ) : (
        <WebhookCard
          keyAction={apiName === WebhookApiName.createWebhook ? 'first' : undefined}
          webhook={webhook!}
        />
      )}
      {!error && webhook?.agentId && (
        <ToolResultSection>
          <ManageLink agentId={webhook.agentId} />
        </ToolResultSection>
      )}
    </ToolResult>
  );
};

WebhookResultRender.displayName = 'WebhookResultRender';

export default WebhookResultRender;
