'use client';

import {
  ToolResult,
  ToolResultSection,
  ToolResultStatus,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import type { SendTestWebhookState, WebhookIdArgs } from '../../types';
import ToolError from '../components/ToolError';
import { getToolError } from '../toolError';

/** Whether the receiver took the sample call; a refusal says why (a paused webhook, mostly). */
const SendTestWebhookRender = ({
  pluginError,
  pluginState,
}: BuiltinRenderProps<WebhookIdArgs, SendTestWebhookState>) => {
  const { t } = useTranslation('plugin');
  const error = getToolError(pluginState, pluginError);
  if (!error && !pluginState) return null;

  return (
    <ToolResult>
      {error ? (
        <ToolResultSection>
          <ToolError error={error} />
        </ToolResultSection>
      ) : pluginState!.accepted ? (
        <ToolResultSection>{t('builtins.builtin-webhook.render.testSent')}</ToolResultSection>
      ) : (
        <ToolResultStatus
          tone={'error'}
          title={t(
            pluginState!.status === 409
              ? 'builtins.builtin-webhook.render.testPaused'
              : 'builtins.builtin-webhook.render.testRefused',
            { status: pluginState!.status },
          )}
        />
      )}
    </ToolResult>
  );
};

SendTestWebhookRender.displayName = 'SendTestWebhookRender';

export default SendTestWebhookRender;
