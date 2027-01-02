'use client';

import {
  ToolResult,
  ToolResultEmpty,
  ToolResultList,
  ToolResultSection,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListSubscriptionsArgs, ListSubscriptionsState } from '../../types';
import ManageLink from '../components/ManageLink';
import SubscriptionSummary from '../components/SubscriptionSummary';
import ToolError from '../components/ToolError';
import { getToolError } from '../toolError';

/**
 * The subscriptions of this topic, or of the whole agent, a row each, with the way to
 * manage them. An agent-wide one also says which topic its events run in.
 */
const ListSubscriptionsRender = memo<
  BuiltinRenderProps<ListSubscriptionsArgs, ListSubscriptionsState>
>(({ args, pluginError, pluginState }) => {
  const { t } = useTranslation('plugin');
  const error = getToolError(pluginState, pluginError);
  const subscriptions = pluginState?.subscriptions;

  if (error)
    return (
      <ToolResult>
        <ToolResultSection>
          <ToolError error={error} />
        </ToolResultSection>
      </ToolResult>
    );
  if (!subscriptions) return null;

  return (
    <ToolResult>
      {subscriptions.length === 0 ? (
        <ToolResultEmpty>
          {t(
            (pluginState.scope ?? args?.scope) === 'agent'
              ? 'builtins.builtin-mcp-events.render.listAgentEmpty'
              : 'builtins.builtin-mcp-events.render.listEmpty',
          )}
        </ToolResultEmpty>
      ) : (
        <>
          <ToolResultList>
            {subscriptions.map((subscription) => (
              <SubscriptionSummary key={subscription.id} subscription={subscription} />
            ))}
          </ToolResultList>
          <ToolResultSection>
            <ManageLink />
          </ToolResultSection>
        </>
      )}
    </ToolResult>
  );
});

ListSubscriptionsRender.displayName = 'ListSubscriptionsRender';

export default ListSubscriptionsRender;
