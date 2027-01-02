import { SendButton as Send } from '@lobehub/editor/react';
import { Flexbox, Icon, Tooltip } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { ListEnd } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { usePermission } from '@/hooks/usePermission';

import { useChatInputResourceAccess } from '../hooks/useChatInputResourceAccess';
import { useFollowUpSend } from '../hooks/useFollowUpSend';
import { selectors, useChatInputStore } from '../store';
import { PendingSendButton, StopButton } from './StateButton';

const SendButton = memo(() => {
  const { t } = useTranslation(['setting', 'chat']);
  const shape = useChatInputStore((s) => s.sendButtonProps?.shape);
  const size = useChatInputStore((s) => s.sendButtonProps?.size);
  const {
    generating,
    disabled,
    loading: dispatching,
    showSendWhileGenerating,
  } = useChatInputStore(selectors.sendButtonProps, isEqual);
  const [send, handleStop] = useChatInputStore((s) => [s.handleSendButton, s.handleStop]);
  // A send that is committed but not yet sent shows as a loading Send: Market
  // agents/skills picked from the @ menu are installing, or uploads are settling.
  const installing = useChatInputStore((s) => s.installingMarketMentions);
  const queuedForUploads = useChatInputStore(selectors.isSendQueuedForUploads);
  const queued = installing || queuedForUploads;

  // During a run the glyph says how this one goes out: the queue icon the tray
  // uses when it queues, the plain Send glyph when it joins the run.
  const { alternate, queues } = useFollowUpSend();

  // Workspace viewer doesn't have `message:create` → backend would 403.
  // OR the permission gate into the existing disabled prop so the button
  // visibly grays out and a tooltip explains why.
  const { allowed: canCreate, reason } = usePermission('create_content');

  // Per-resource General-access gating: a member with view-only access on the
  // bound agent/group can read the conversation but the server rejects sends.
  const { canUseResource } = useChatInputResourceAccess();
  const viewOnly = !canUseResource;
  const canSend = canCreate && !viewOnly;

  // Only a pending send spins, inside Send itself. A running turn shows a static
  // Stop; the run is indicated once, by the host's status or RunningIndicator.
  // Send sits beside Stop for the follow-up the user typed (Enter sends too).
  const renderSend = (pending: boolean) =>
    pending ? (
      <PendingSendButton shape={shape} size={size} />
    ) : (
      // One element for both glyphs: a swap between pressing and releasing the
      // mouse must not remount the button and lose the click.
      <Send
        aria-label={t(queues ? 'input.queue' : 'input.send', { ns: 'chat' })}
        disabled={disabled || !canSend}
        shape={shape}
        size={size}
        onClick={canSend ? () => send({ alternate }) : undefined}
        {...(queues && { icon: <Icon icon={ListEnd} size={ICON_SIZE.sm} /> })}
      />
    );
  const stop = <StopButton shape={shape} size={size} onStop={() => handleStop()} />;
  const button =
    generating && showSendWhileGenerating ? (
      <Flexbox horizontal align={'center'} gap={8}>
        {stop}
        {renderSend(queued)}
      </Flexbox>
    ) : generating ? (
      stop
    ) : (
      renderSend(queued || !!dispatching)
    );

  if (!canCreate) return <Tooltip title={reason}>{button}</Tooltip>;
  if (viewOnly) return <Tooltip title={t('permission.viewOnlySendTip')}>{button}</Tooltip>;
  return button;
});

SendButton.displayName = 'SendButton';

export default SendButton;
