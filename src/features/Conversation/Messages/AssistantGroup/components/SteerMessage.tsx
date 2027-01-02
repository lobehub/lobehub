import { Flexbox } from '@lobehub/ui';
import { memo } from 'react';

import { useDensity } from '@/styles/density';

import { dataSelectors, useConversationStore } from '../../../store';
import UserMessage from '../../User';

/** What a standalone row has above it, minus the chain gap a steer row has instead. */
const ACTION_BAR_HEIGHT = 28;
const CHAIN_GAP = 4;

interface SteerMessageProps {
  id: string;
}

/**
 * A queued follow-up rendered inside the turn it steered. It is the same user
 * row as a standalone message — avatar, title, bubble and the steer arrow
 * (driven by `metadata.steer`) — with editing disabled: hovering it must not
 * claim the message action bar from the assistant turn that hosts it.
 */
const SteerMessage = memo<SteerMessageProps>(({ id }) => {
  // Extra space around a steer bubble so it sits as far from the surrounding turn
  // output as a standalone user row does: that row is separated from the previous
  // reply by the reply's action row (gap + bar) and its block padding. Any other
  // value makes the bubble jump when its message joins the turn above it.
  const { compact } = useDensity();
  const spacing = (compact ? 6 : 8) * 2 + ACTION_BAR_HEIGHT - CHAIN_GAP;
  const exists = useConversationStore((s) => !!dataSelectors.getDisplayMessageById(id)(s));

  if (!exists) return null;

  return (
    <Flexbox data-steer-message={id} paddingBlock={spacing}>
      <UserMessage disableEditing id={id} index={0} />
    </Flexbox>
  );
});

SteerMessage.displayName = 'SteerMessage';

export default SteerMessage;
