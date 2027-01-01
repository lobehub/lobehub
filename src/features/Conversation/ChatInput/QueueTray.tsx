'use client';

import type { FollowUpBehavior } from '@lobechat/types';
import { ActionIcon, Flexbox, Icon, Image, Tooltip, useMotionComponent } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowUp, Info, ListEnd, Pencil, Trash2 } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { memo, useState } from 'react';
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
import { dissolveQueueRow } from './dissolveQueueRow';
import { getQueuedHintKey, isLocalHeteroRunInContext } from './utils';

const PREVIEW_SIZE = 28;

const ROW_SPRING = { damping: 38, stiffness: 560, type: 'spring' } as const;

const NARROW = '@container (max-width: 480px)';

const styles = stylex.create({
  content: {
    overflow: 'hidden',
    flexGrow: '0',
    flexShrink: '1',
    flexBasis: 'auto',
    minWidth: 0,
  },
  row: {
    position: 'relative',
    containerType: 'inline-size',
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    paddingBlock: '6px',
    paddingInlineStart: densityTokens['--lobe-density-content-gap'],
    paddingInlineEnd: '8px',
    fontSize: '13px',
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
  itemDivider: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorFillTertiary,
    borderStartStartRadius: 0,
    borderStartEndRadius: 0,
  },
  spacer: { flexGrow: 1 },
  text: {
    overflow: 'hidden',
    flexGrow: '0',
    flexShrink: '1',
    flexBasis: 'auto',
    minWidth: 0,
    fontSize: '13px',
    lineHeight: 1.4,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // Clip only below the tray. When sending a middle row the rows above
  // it start outside the new bounds and slide down into the gap.
  tray: { clipPath: 'inset(-100% 0 0)' },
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

interface Deletion {
  index: number;
  message: QueuedMessage;
}

// The real queue can be empty before the last row finishes dissolving.
// Keep only its visual slot alive, never reinsert it in the store.
const QueueTray = memo(() => {
  const { tray } = useQueueView();
  const [deletions, setDeletions] = useState<Deletion[]>([]);
  if (!tray.length && !deletions.length) return null;

  const rows = [...tray];
  for (const { index, message } of deletions) {
    if (!rows.some((row) => row.id === message.id)) rows.splice(index, 0, message);
  }

  return (
    <QueueRows
      deletions={deletions}
      queuedMessages={rows}
      onRelease={(id) => setDeletions((items) => items.filter((item) => item.message.id !== id))}
      onRetain={(item) => setDeletions((items) => [...items, item])}
    />
  );
});

interface QueueRowsProps {
  deletions: Deletion[];
  onRelease: (id: string) => void;
  onRetain: (item: Deletion) => void;
  queuedMessages: QueuedMessage[];
}

const QueueRows = ({ deletions, onRelease, onRetain, queuedMessages }: QueueRowsProps) => {
  const m = useMotionComponent();
  const reduceMotion = useReducedMotion();
  const { canUseResource } = useConversationResourceAccess();
  const { t } = useTranslation('chat');
  const context = useConversationStore((s) => s.context);
  const { edit, isSending, remove, sendNow, withdrawing } = useQueuedMessageActions();

  const waitsForRunEnd = useChatStore(operationSelectors.isQueueDrainedAtRunEnd(context));
  const isLocalHeteroRun = useChatStore(isLocalHeteroRunInContext(context));
  const followUpMode = useUserStore(userGeneralSettingsSelectors.followUpBehavior);
  const restartUnsteerableRun = useUserStore(userGeneralSettingsSelectors.restartUnsteerableRun);
  const steerUnsupported = useChatStore(operationSelectors.isRunSteerUnsupported(context));

  const deleteRow = async (row: HTMLElement, message: QueuedMessage, index: number) => {
    if (reduceMotion) return remove(message);
    onRetain({ index, message });
    try {
      if (await remove(message)) await dissolveQueueRow(row);
    } finally {
      onRelease(message.id);
    }
  };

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
  const isBlockedOnLocalRun = (msg: QueuedMessage) =>
    isLocalHeteroRun && !waitsForRunEnd && !canSteerClientRun(msg);
  const firstHeld = waiting.findIndex(
    (msg) => (msg.followUpMode ?? followUpMode) === 'queue' || isBlockedOnLocalRun(msg),
  );
  const steering = new Set(firstHeld === -1 ? waiting : waiting.slice(0, firstHeld));
  const held = firstHeld === -1 ? [] : waiting.slice(firstHeld);
  const heldHasExplicitQueue = held.some((msg) => (msg.followUpMode ?? followUpMode) === 'queue');
  const modeOf = (msg: QueuedMessage): FollowUpBehavior => (steering.has(msg) ? 'steer' : 'queue');
  const hintTextOf = (mode: FollowUpBehavior) => {
    const key = getQueuedHintKey({
      count: mode === 'steer' ? steering.size : heldHasExplicitQueue ? held.length : 1,
      mode,
      restartsRun: mode === 'steer' && restartUnsteerableRun && steerUnsupported,
      steerUnsupported,
      waitsForRunEnd,
    });
    return key ? t(key) : undefined;
  };

  return (
    <Flexbox {...stylex.props(styles.tray)} gap={0}>
      {queuedMessages.map((msg, index) => {
        const previews = msg.filesPreview ?? [];
        const deleting = deletions.some(({ message }) => message.id === msg.id);
        const busy = withdrawing?.id === msg.id || deleting;
        const rowHint =
          msg.localSteer === 'unknown'
            ? t('inputQueue.steerDeliveryUnknownHint')
            : // An attachment or selection cannot join a running turn; it starts the next one.
              modeOf(msg) === 'steer' && !waitsForRunEnd && !canSteerClientRun(msg)
              ? t('inputQueue.queuedHint')
              : hintTextOf(modeOf(msg));
        return (
          <m.div
            {...stylex.props(styles.row, index > 0 && styles.itemDivider)}
            animate={{ opacity: 1, y: 0 }}
            inert={deleting}
            initial={reduceMotion ? false : { opacity: 0, y: 32 }}
            key={msg.id}
            layout={reduceMotion ? false : 'position'}
            transition={ROW_SPRING}
          >
            <Icon {...stylex.props(styles.icon)} icon={ListEnd} />
            <Flexbox horizontal align={'center'} {...stylex.props(styles.content)} gap={8}>
              {previews.length > 0 && (
                <Flexbox horizontal flex={'none'} gap={4}>
                  {previews.map((file) => (
                    <QueuedFilePreview file={file} key={file.id} />
                  ))}
                </Flexbox>
              )}
              {msg.content && <Flexbox {...stylex.props(styles.text)}>{msg.content}</Flexbox>}
            </Flexbox>
            {/* The send timing is this message's own caption, so it rides the
                message row right after the content instead of taking a line.
                Several queued messages are merged into a single send on drain,
                so the wording changes with the queue size. Omitted while a
                runtime-dependent agent's steer capability is still unknown. */}
            {rowHint && (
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
            )}
            <div {...stylex.props(styles.spacer)} />
            <ActionIcon
              aria-label={t('inputQueue.edit')}
              disabled={busy}
              icon={Pencil}
              loading={withdrawing?.id === msg.id && withdrawing.action === 'edit'}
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
              onClick={(event) => sendNow([msg], event.currentTarget)}
            />
            <ActionIcon
              aria-label={t('inputQueue.delete')}
              disabled={busy}
              icon={Trash2}
              loading={withdrawing?.id === msg.id && withdrawing.action === 'delete'}
              size="small"
              title={t('inputQueue.delete')}
              onClick={(event) => deleteRow(event.currentTarget.parentElement!, msg, index)}
            />
          </m.div>
        );
      })}
    </Flexbox>
  );
};

QueueTray.displayName = 'QueueTray';

export default QueueTray;
