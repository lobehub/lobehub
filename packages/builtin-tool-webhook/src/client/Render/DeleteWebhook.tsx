'use client';

import { ToolResult, ToolResultSection } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import type { DeleteWebhookState, WebhookIdArgs } from '../../types';
import ToolError from '../components/ToolError';
import { getToolError } from '../toolError';

/** The webhook is gone: its URL no longer takes calls. */
const DeleteWebhookRender = ({
  pluginError,
  pluginState,
}: BuiltinRenderProps<WebhookIdArgs, DeleteWebhookState>) => {
  const { t } = useTranslation('plugin');
  const error = getToolError(pluginState, pluginError);
  if (!error && !pluginState?.deleted) return null;

  return (
    <ToolResult>
      <ToolResultSection>
        {error ? <ToolError error={error} /> : t('builtins.builtin-webhook.render.deletedWebhook')}
      </ToolResultSection>
    </ToolResult>
  );
};

DeleteWebhookRender.displayName = 'DeleteWebhookRender';

export default DeleteWebhookRender;
