'use client';

import {
  ToolResult,
  ToolResultList,
  ToolResultSection,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';

import type { SubscriptionState } from '../../types';
import ManageLink from '../components/ManageLink';
import SubscriptionSummary from '../components/SubscriptionSummary';
import ToolError from '../components/ToolError';
import { getToolError } from '../toolError';

/**
 * The subscription a call made, renamed or checked: its name, what it follows, how it
 * is doing now and where to find it later. A failure names its cause instead.
 */
const SubscriptionResultRender = ({
  pluginError,
  pluginState,
}: BuiltinRenderProps<unknown, Pick<SubscriptionState, 'subscription'>>) => {
  const error = getToolError(pluginState, pluginError);
  const subscription = pluginState?.subscription;
  if (!error && !subscription) return null;

  return (
    <ToolResult>
      {error ? (
        <ToolResultSection>
          <ToolError error={error} />
        </ToolResultSection>
      ) : (
        <ToolResultList>
          <SubscriptionSummary detailed subscription={subscription!} />
        </ToolResultList>
      )}
      {!error && (
        <ToolResultSection>
          <ManageLink />
        </ToolResultSection>
      )}
    </ToolResult>
  );
};

SubscriptionResultRender.displayName = 'SubscriptionResultRender';

export default SubscriptionResultRender;
