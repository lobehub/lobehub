'use client';

import { ToolResult, ToolResultSection } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UnsubscribeEventArgs, UnsubscribeEventState } from '../../types';
import ToolError from '../components/ToolError';
import { getToolError } from '../toolError';

/** The subscription is gone — the agent can remove one without asking, so say so. */
const UnsubscribeEventRender = memo<
  BuiltinRenderProps<UnsubscribeEventArgs, UnsubscribeEventState>
>(({ pluginError, pluginState }) => {
  const { t } = useTranslation('plugin');
  const error = getToolError(pluginState, pluginError);
  if (!error && !pluginState?.removed) return null;

  return (
    <ToolResult>
      <ToolResultSection>
        {error ? <ToolError error={error} /> : t('builtins.builtin-mcp-events.render.unsubscribed')}
      </ToolResultSection>
    </ToolResult>
  );
});

UnsubscribeEventRender.displayName = 'UnsubscribeEventRender';

export default UnsubscribeEventRender;
