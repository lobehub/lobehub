'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Flexbox, Icon, Markdown } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  SendAttachmentsOutcome,
  SendMessageAttachment,
  SendMessageEmbed,
} from '../../../types';
import Attachments from './Attachments';
import { pairAttachmentFailures, shortenId } from './utils';

/**
 * The params the three send APIs share. Each names its destination
 * differently — `channelId` (sendMessage), `userId` (sendDirectMessage),
 * `threadId` (replyToThread) — and the card shows whichever is present.
 */
interface SendArgs {
  attachments?: SendMessageAttachment[];
  channelId?: string;
  content?: string;
  embeds?: SendMessageEmbed[];
  replyTo?: string;
  threadId?: string;
  userId?: string;
}

interface SendState extends SendAttachmentsOutcome {
  channelId?: string;
  messageId?: string;
  threadId?: string;
}

const styles = stylex.create({
  // One message bubble: reply quote, text and attachments, as the recipient's
  // client shows them. Sized to its content like a chat bubble.
  bubble: {
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: 12,
    maxWidth: '100%',
    paddingBlock: 10,
    paddingInline: 12,
    width: 'fit-content',
  },
  quote: {
    borderInlineStartColor: cssVar.colorBorder,
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 2,
    color: cssVar.colorTextTertiary,
    fontSize: 12,
    lineHeight: '18px',
    paddingInlineStart: 8,
  },
  text: { maxHeight: 280, overflowY: 'auto' },
  container: { paddingBlock: 4 },
  status: {
    color: cssVar.colorTextSecondary,
    fontSize: 12,
    lineHeight: '20px',
    minWidth: 0,
  },
  target: {
    color: cssVar.colorTextTertiary,
    fontFamily: cssVar.fontFamilyCode,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  warning: { color: cssVar.colorWarningText },
});

const Dot = () => <span>·</span>;

/**
 * Result card for an outbound IM message, drawn as the message itself: a bubble
 * with the text and its attachments, and a delivery line under it — the way an
 * IM client shows a sent message. Replaces the raw param table, where
 * attachments showed up as a JSON blob.
 */
const SendMessage = memo<BuiltinRenderProps<SendArgs, SendState, string>>(
  ({ args, pluginState }) => {
    const { t } = useTranslation('plugin');

    const text = args?.content?.trim();
    const failures = pluginState?.attachmentFailures ?? [];
    const rows = pairAttachmentFailures(args?.attachments, failures);
    const embedCount = args?.embeds?.length ?? 0;
    const target =
      pluginState?.threadId ??
      pluginState?.channelId ??
      args?.threadId ??
      args?.channelId ??
      args?.userId;

    if (!text && rows.length === 0 && !pluginState) return null;

    // A send that delivered nothing comes back as an error, and errored calls
    // render the generic error view instead of this card — so reaching here
    // means at least the text, an embed or one attachment got through.
    let status: ReactNode = null;
    if (pluginState) {
      status = (
        <>
          <Icon
            color={failures.length > 0 ? cssVar.colorWarning : cssVar.colorSuccess}
            icon={failures.length > 0 ? CircleAlert : CircleCheck}
            size={ICON_SIZE.sm}
          />
          <span>{t('builtins.lobe-message.send.sent')}</span>
          {target && (
            <>
              <Dot />
              <span {...stylex.props(styles.target)} title={target}>
                {shortenId(target)}
              </span>
            </>
          )}
          {embedCount > 0 && (
            <>
              <Dot />
              <span>{t('builtins.lobe-message.send.embeds', { count: embedCount })}</span>
            </>
          )}
          {failures.length > 0 && (
            <>
              <Dot />
              <span {...stylex.props(styles.warning)}>
                {t('builtins.lobe-message.send.attachmentFailures', { count: failures.length })}
              </span>
            </>
          )}
        </>
      );
    }

    const hasBubble = !!text || rows.length > 0 || !!args?.replyTo;

    return (
      <Flexbox gap={6} {...stylex.props(styles.container)}>
        {hasBubble && (
          <Flexbox gap={8} {...stylex.props(styles.bubble)}>
            {args?.replyTo && (
              <div {...stylex.props(styles.quote)} title={args.replyTo}>
                {t('builtins.lobe-message.send.replyTo', { id: shortenId(args.replyTo) })}
              </div>
            )}
            {text && (
              <div {...stylex.props(styles.text)}>
                <Markdown fontSize={14} variant={'chat'}>
                  {text}
                </Markdown>
              </div>
            )}
            {rows.length > 0 && <Attachments rows={rows} />}
          </Flexbox>
        )}
        {status && (
          <Flexbox horizontal align={'center'} gap={6} {...stylex.props(styles.status)}>
            {status}
          </Flexbox>
        )}
      </Flexbox>
    );
  },
);

SendMessage.displayName = 'MessageSendMessageRender';

export default SendMessage;
