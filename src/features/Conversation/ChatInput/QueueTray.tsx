'use client';

import type { FollowUpBehavior } from '@lobechat/types';
import { ActionIcon, Flexbox, Icon, Image, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowUp, Info, ListEnd, Pencil, Trash2 } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import FileIcon from '@/components/FileIcon';
import { ICON_SIZE } from '@/const/iconSize';
import { useChatStore } from '@/store/chat';
import { operationSelectors } from '@/store/chat/selectors';
import { canSteerClientRun } from '@/store/chat/slices/agentRun/actions/transports/client/clientSteer';
import type { QueuedFile, QueuedMessage } from '@/store/chat/slices/operation/types';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';
import { densityTokens } from '@/styles/density.stylex';

import { useConversationResourceAccess } from '../hooks/useConversationResourceAccess';
import { useQueuedMessageActions } from '../hooks/useQueuedMessageActions';
import { useQueueView } from '../hooks/useQueueView';
import { useConversationStore } from '../store';
import { getQueuedHintKey } from './utils';

const PREVIEW_SIZE = 28;

const NARROW = '@container (max-width: 480px)';

const styles = stylex.create({
  container: {
    containerType: 'inline-size',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorFillSecondary,
    borderBlockEndWidth: 0,
    borderBlockEndStyle: 'none',
    borderBlockEndColor: 'currentcolor',
    borderStartStartRadius: '12px',
    borderStartEndRadius: '12px',
    borderEndStartRadius: 0,
    borderEndEndRadius: 0,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
  },
  fileChip: {
    overflow: 'hidden',
    flexShrink: 0,
    maxWidth: '160px',
    height: '28px',
    paddingBlock: 0,
    paddingInline: '6px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorFillTertiary,
    borderRadius: '6px',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    whiteSpace: 'nowrap',
  },
  fileChipName: { overflow: 'hidden', textOverflow: 'ellipsis' },
  hint: {
    display: 'inline-flex',
    flex: 'none',
    gap: '4px',
    alignItems: 'center',
    fontSize: '12px',
    color: cssVar.colorTextDescription,
  },
  // Too narrow to spare a sentence on the send timing: keep the meaning on the
  // glyph's tooltip instead of squeezing the message text.
  hintGlyph: {
    cursor: 'help',
    display: { default: 'none', [NARROW]: 'inline-flex' },
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: '4px',
    color: 'inherit',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
  hintText: {
    whiteSpace: 'nowrap',
    display: { default: null, [NARROW]: 'none' },
  },
  icon: { flexShrink: 0, color: cssVar.colorTextDescription },
  imageThumb: {
    flexShrink: 0,
    width: '28px',
    height: '28px',
    marginBlock: 0,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorFillTertiary,
    borderRadius: '6px',
    boxShadow: 'none',
  },
  imageThumbImage: { width: '28px', height: '28px', objectFit: 'cover' },
  item: {
    paddingBlock: '6px',
    paddingInlineStart: densityTokens['--lobe-density-content-gap'],
    paddingInlineEnd: '8px',
    fontSize: '13px',
  },
  itemDivider: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorFillTertiary,
  },
  text: {
    overflow: 'hidden',
    minWidth: 0,
    fontSize: '13px',
    lineHeight: 1.4,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

const isImageFile = (f: QueuedFile) => f.mimeType.startsWith('image') && !!f.url;

interface QueuedFilePreviewProps {
  file: QueuedFile;
}

const QueuedFilePreview = memo<QueuedFilePreviewProps>(({ file }) => {
  if (isImageFile(file)) {
    // Use @lobehub/ui Image so click-to-zoom preview works. Lock both wrapper
    // and inner <img> to PREVIEW_SIZE — `size` alone doesn't constrain the
    // intrinsic image dimensions inside a flex row.
    return (
      <Image
        alt={file.name}
        objectFit={'cover'}
        size={PREVIEW_SIZE}
        src={file.url}
        title={file.name}
        variant={'borderless'}
        classNames={{
          image: stylex.props(styles.imageThumbImage).className,
          wrapper: stylex.props(styles.imageThumb).className,
        }}
        styles={{
          image: { height: PREVIEW_SIZE, width: PREVIEW_SIZE },
          wrapper: { height: PREVIEW_SIZE, width: PREVIEW_SIZE },
        }}
      />
    );
  }

  return (
    <Flexbox
      horizontal
      align={'center'}
      {...stylex.props(styles.fileChip)}
      gap={4}
      title={file.name}
    >
      <FileIcon fileName={file.name} fileType={file.mimeType} size={ICON_SIZE.xs} />
      <span {...stylex.props(styles.fileChipName)}>{file.name}</span>
    </Flexbox>
  );
});

QueuedFilePreview.displayName = 'QueuedFilePreview';

const QueueTray = memo(() => {
  const { canUseResource } = useConversationResourceAccess();
  const { t } = useTranslation('chat');
  const context = useConversationStore((s) => s.context);
  const { tray: queuedMessages } = useQueueView();
  const { edit, isSending, remove, sendNow, withdrawing } = useQueuedMessageActions();

  const waitsForRunEnd = useChatStore(operationSelectors.isQueueDrainedAtRunEnd(context));
  const followUpMode = useUserStore(userGeneralSettingsSelectors.followUpBehavior);
  const restartUnsteerableRun = useUserStore(userGeneralSettingsSelectors.restartUnsteerableRun);
  const steerUnsupported = useChatStore(operationSelectors.isRunSteerUnsupported(context));

  if (queuedMessages.length === 0) return null;
  // Defense-in-depth: normally a view-only member can't enqueue at all, but a
  // mid-session access downgrade could leave items behind — never offer
  // "send now" then.
  if (!canUseResource) return null;

  // The queue drains as one take-all and is merged into a single send, so a
  // multi-item queue has to say "merges" instead of "sends". A heterogeneous
  // CLI run only drains once the whole run ends, not after the current step.
  // One that joins the running turn is not here: it shows in the conversation.
  // A message can be sent with the other behavior than the setting
  // (Cmd/Ctrl+Enter). The queue keeps its order: rows up to the first one sent
  // to queue steer; from it on, every row waits for the run end.
  const waiting = queuedMessages.filter((msg) => !msg.localSteer);
  const firstQueued = waiting.findIndex((msg) => (msg.followUpMode ?? followUpMode) === 'queue');
  const steering = new Set(firstQueued === -1 ? waiting : waiting.slice(0, firstQueued));
  const modeOf = (msg: QueuedMessage): FollowUpBehavior => (steering.has(msg) ? 'steer' : 'queue');
  const hintTextOf = (mode: FollowUpBehavior) =>
    t(
      getQueuedHintKey({
        count: mode === 'steer' ? steering.size : waiting.length - steering.size,
        mode,
        restartsRun: mode === 'steer' && restartUnsteerableRun && steerUnsupported,
        waitsForRunEnd,
      }),
    );

  return (
    <Flexbox {...stylex.props(styles.container)} gap={0}>
      {queuedMessages.map((msg, index) => {
        const previews = msg.filesPreview ?? [];
        const busy = withdrawing?.id === msg.id;
        const rowHint =
          msg.localSteer === 'unknown'
            ? t('inputQueue.steerDeliveryUnknownHint')
            : // An attachment or selection cannot join a running turn; it starts the next one.
              modeOf(msg) === 'steer' && !waitsForRunEnd && !canSteerClientRun(msg)
              ? t('inputQueue.queuedHint')
              : hintTextOf(modeOf(msg));
        return (
          <Flexbox
            horizontal
            align="center"
            {...stylex.props(styles.item, index > 0 && styles.itemDivider)}
            gap={8}
            key={msg.id}
          >
            <Icon {...stylex.props(styles.icon)} icon={ListEnd} />
            <Flexbox
              horizontal
              align={'center'}
              flex={'0 1 auto'}
              gap={8}
              style={{ minWidth: 0, overflow: 'hidden' }}
            >
              {previews.length > 0 && (
                <Flexbox horizontal flex={'none'} gap={4}>
                  {previews.map((file) => (
                    <QueuedFilePreview file={file} key={file.id} />
                  ))}
                </Flexbox>
              )}
              {msg.content && (
                <Flexbox {...stylex.props(styles.text)} flex={'0 1 auto'}>
                  {msg.content}
                </Flexbox>
              )}
            </Flexbox>
            {/* The send timing is this message's own caption, so it rides the
                message row right after the content instead of taking a line.
                Several queued messages are merged into a single send on drain,
                so the wording changes with the queue size. */}
            <span {...stylex.props(styles.hint)}>
              {/* Collapsed form. It is display:none while the sentence fits, so
                  it adds no tab stop there; when it shows it is a real
                  focusable control carrying the wording as its name. */}
              <Tooltip title={rowHint}>
                <button aria-label={rowHint} {...stylex.props(styles.hintGlyph)} type={'button'}>
                  <Icon icon={Info} size={ICON_SIZE.xs} />
                </button>
              </Tooltip>
              <span {...stylex.props(styles.hintText)}>{rowHint}</span>
            </span>
            <div style={{ flex: 1 }} />
            <ActionIcon
              aria-label={t('inputQueue.edit')}
              disabled={busy}
              icon={Pencil}
              loading={busy && withdrawing.action === 'edit'}
              size="small"
              title={t('inputQueue.edit')}
              onClick={() => edit(msg)}
            />
            <ActionIcon
              aria-label={t('inputQueue.sendNow')}
              disabled={isSending || busy}
              icon={ArrowUp}
              size="small"
              title={t('inputQueue.sendNow')}
              onClick={() => sendNow([msg])}
            />
            <ActionIcon
              aria-label={t('inputQueue.delete')}
              disabled={busy}
              icon={Trash2}
              loading={busy && withdrawing.action === 'delete'}
              size="small"
              title={t('inputQueue.delete')}
              onClick={() => remove(msg)}
            />
          </Flexbox>
        );
      })}
    </Flexbox>
  );
});

QueueTray.displayName = 'QueueTray';

export default QueueTray;
