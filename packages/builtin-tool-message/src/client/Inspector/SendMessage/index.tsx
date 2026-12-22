'use client';

import { inspectorTextStyles, shinyTextStyles } from '@lobechat/shared-tool-ui/styles';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { cssVar, cx, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SendAttachmentsOutcome } from '../../../types';
import PlatformChip from '../../components/PlatformChip';

interface SendArgs {
  platform?: string;
}

type Props = BuiltinInspectorProps<SendArgs, SendAttachmentsOutcome>;

const TITLE_KEY = {
  replyToThread: 'builtins.lobe-message.apiName.replyToThread',
  sendDirectMessage: 'builtins.lobe-message.apiName.sendDirectMessage',
  sendMessage: 'builtins.lobe-message.apiName.sendMessage',
} as const;

export type SendApiName = keyof typeof TITLE_KEY;

/**
 * Header for the send APIs: "Send message [logo Feishu]". The destination id stays
 * in the card body — in a one-line header it is noise.
 */
const createSendInspector = (apiName: SendApiName) => {
  const Inspector = memo<Props>(
    ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
      const { t } = useTranslation('plugin');

      const platform = args?.platform || partialArgs?.platform;
      const busy = !!(isArgumentsStreaming || isLoading);
      const failed = busy ? 0 : (pluginState?.attachmentFailures?.length ?? 0);

      return (
        <div className={inspectorTextStyles.root}>
          {/* Only the title shimmers while busy; the chip keeps its logo colours. */}
          <span className={cx(busy && shinyTextStyles.shinyText)}>{t(TITLE_KEY[apiName])}</span>
          {platform && <PlatformChip platform={platform} />}
          {failed > 0 && (
            <Text
              as={'span'}
              color={cssVar.colorWarningText}
              fontSize={12}
              style={{ marginInlineStart: 6 }}
            >
              {t('builtins.lobe-message.send.attachmentFailures', { count: failed })}
            </Text>
          )}
        </div>
      );
    },
  );
  Inspector.displayName = `Message${apiName}Inspector`;
  return Inspector as unknown as BuiltinInspector;
};

export default createSendInspector;
