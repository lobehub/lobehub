import type { ContactUserProfile } from '@lobechat/types';

import ShareOwnerContactCard from '@/business/client/features/ShareOwnerContactCard';
import ShareTipAction from '@/business/client/features/ShareTipAction';

import type { ShareRefusalTip } from './shareRefusal';

/**
 * Under a shared Agent's failure reply that a share limit refused: the creator's card when the
 * limit is theirs to raise, and the way to tip the Agent when a tip lifts it. The reply's own
 * text says why; there is no retry button, since the limit still holds.
 */
export function ShareRefusalActions({
  owner,
  tip,
}: {
  owner?: ContactUserProfile;
  tip?: ShareRefusalTip;
}) {
  return (
    <>
      {owner && <ShareOwnerContactCard owner={owner} />}
      {tip && <ShareTipAction {...tip} />}
    </>
  );
}
