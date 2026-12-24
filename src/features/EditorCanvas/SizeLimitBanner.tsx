'use client';

import { Flexbox } from '@lobehub/ui';
import { type CSSProperties, memo } from 'react';
import { useTranslation } from 'react-i18next';

import { NoticeAlert } from '@/components/NoticeAlert';
import { useDocumentStore } from '@/store/document';

import ShrinkTips from './ShrinkTips';
import { getSizeBannerVariant, type SizeBannerVariant } from './sizeNotice';
import { useDocumentSizeNotice } from './useDocumentSizeNotice';

export interface SizeLimitBannerProps {
  documentId?: string;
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
  saved: 'pageEditor.sizeLimit.blocked.savedTitle',
} as const satisfies Record<SizeBannerVariant, string>;

const DESCRIPTION_KEY = {
  grace: 'pageEditor.sizeLimit.grace.description',
  refused: 'pageEditor.sizeLimit.blocked.refusedDescription',
  room: 'pageEditor.sizeLimit.blocked.roomDescription',
  saved: 'pageEditor.sizeLimit.blocked.savedDescription',
} as const satisfies Record<SizeBannerVariant, string>;

/**
 * Banner for a page past its plan's per-page size limit; see
 * {@link getSizeBannerVariant}. It stays until the page is back under the limit.
 * Past the grace it offers ways to shrink the page beside the upgrade.
 */
const SizeLimitBanner = memo<SizeLimitBannerProps>(({ documentId, sticky }) => {
  const { t } = useTranslation('file');
  const size = useDocumentSizeNotice(documentId);
  const room = useDocumentStore((s) => (documentId ? !!s.documents[documentId]?.collab : false));
  const variant = getSizeBannerVariant(size?.notice, { room });
  if (!size || !variant) return null;

  const { action, values } = size;
  const blocked = variant !== 'grace';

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
            <ShrinkTips />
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
