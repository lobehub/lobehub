'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SendAttachmentsOutcome } from '../../../types';
import PlatformIcon from '../../components/PlatformIcon';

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
        <InspectorRow
          active={busy}
          subjectIcon={platform && <PlatformIcon platform={platform} />}
          title={t(TITLE_KEY[apiName])}
          error={
            failed > 0 && t('builtins.lobe-message.send.attachmentFailures', { count: failed })
          }
          subject={
            platform && t(`builtins.lobe-message.platform.${platform}`, { defaultValue: platform })
          }
        />
      );
    },
  );
  Inspector.displayName = `Message${apiName}Inspector`;
  return Inspector as unknown as BuiltinInspector;
};

export default createSendInspector;
