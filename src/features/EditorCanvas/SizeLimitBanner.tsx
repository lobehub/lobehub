'use client';

import { Flexbox } from '@lobehub/ui';
import { type CSSProperties, memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { NoticeAlert } from '@/components/NoticeAlert';
import { useDocumentStore } from '@/store/document';

import ShrinkTips from './ShrinkTips';
import { getSizeBannerVariant, type SizeBannerVariant } from './sizeNotice';
import { useDocumentSizeNotice } from './useDocumentSizeNotice';

export interface SizeLimitBannerProps {
  documentId?: string;
  /**
   * Leaves a room the size limit blocked, to trim the page alone. Offered past
   * the grace on a room page; without it the banner only offers the upgrade.
   */
  roomAction?: ReactNode;
  /**
   * Keeps the notice pinned to the top of the scrolling body, so it stays
   * visible when the banner sits inside the scroll host. A host that renders
   * the banner above its scroll area leaves this off.
   */
  sticky?: boolean;
}

const BANNER_STYLE: CSSProperties = { marginBlock: 8 };
const STICKY_BANNER_STYLE: CSSProperties = {
  ...BANNER_STYLE,
  insetBlockStart: 0,
  position: 'sticky',
  zIndex: 2,
};

const TITLE_KEY = {
  grace: 'pageEditor.sizeLimit.grace.title',
  refused: 'pageEditor.sizeLimit.blocked.refusedTitle',
  room: 'pageEditor.sizeLimit.blocked.savedTitle',
  roomReadOnly: 'pageEditor.sizeLimit.blocked.savedTitle',
  saved: 'pageEditor.sizeLimit.blocked.savedTitle',
} as const satisfies Record<SizeBannerVariant, string>;

const DESCRIPTION_KEY = {
  grace: 'pageEditor.sizeLimit.grace.description',
  refused: 'pageEditor.sizeLimit.blocked.refusedDescription',
  room: 'pageEditor.sizeLimit.blocked.roomDescription',
  roomReadOnly: 'pageEditor.sizeLimit.blocked.roomReadOnlyDescription',
  saved: 'pageEditor.sizeLimit.blocked.savedDescription',
} as const satisfies Record<SizeBannerVariant, string>;

// Shrinking happens outside a blocked room, so a room page offers leaving it instead.
const extraActionOf = (variant: SizeBannerVariant, roomAction: ReactNode) => {
  switch (variant) {
    case 'room': {
      return roomAction;
    }
    case 'roomReadOnly': {
      return null;
    }
    default: {
      return <ShrinkTips />;
    }
  }
};

/**
 * Banner for a page past its plan's per-page size limit; see
 * {@link getSizeBannerVariant}. It stays until the page is back under the limit.
 * Past the grace it offers ways to shrink the page beside the upgrade.
 */
const SizeLimitBanner = memo<SizeLimitBannerProps>(({ documentId, roomAction, sticky }) => {
  const { t } = useTranslation('file');
  const size = useDocumentSizeNotice(documentId);
  const room = useDocumentStore((s) => (documentId ? !!s.documents[documentId]?.collab : false));
  const variant = getSizeBannerVariant(size?.notice, { canLeaveRoom: !!roomAction, room });
  if (!size || !variant) return null;

  const { action, values } = size;
  const blocked = variant !== 'grace';
  const extra = extraActionOf(variant, roomAction);

  return (
    // Keyed by variant, so a change of severity remounts instead of morphing.
    <NoticeAlert
      showIcon
      description={t(DESCRIPTION_KEY[variant])}
      key={variant}
      style={sticky ? STICKY_BANNER_STYLE : BANNER_STYLE}
      title={t(TITLE_KEY[variant], values)}
      type={blocked ? 'error' : 'warning'}
      action={
        blocked ? (
          <Flexbox horizontal align={'center'} gap={8}>
            {extra}
            {action}
          </Flexbox>
        ) : (
          action
        )
      }
    />
  );
});

SizeLimitBanner.displayName = 'SizeLimitBanner';

export default SizeLimitBanner;
