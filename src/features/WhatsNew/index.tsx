'use client';

import { createModal } from '@lobehub/ui';
import { memo, useEffect, useRef } from 'react';

import { useBusinessWhatsNewItems } from '@/business/client/hooks/useBusinessWhatsNewItems';
import { useUserStore } from '@/store/user';
import { preferenceSelectors } from '@/store/user/selectors';

import WhatsNewContent from './Content';
import { decideWhatsNew } from './decide';
import { WHATS_NEW_ITEMS } from './items';
import type { WhatsNewItem } from './types';

export const openWhatsNewModal = (items: WhatsNewItem[], onClosed: () => void) =>
  createModal({
    content: <WhatsNewContent items={items} />,
    maskClosable: true,
    onOpenChangeComplete: (open) => {
      if (!open) onClosed();
    },
    styles: {
      content: { overflow: 'hidden', padding: 0 },
      header: { display: 'none' },
    },
    width: 'min(92vw, 560px)',
  });

const WhatsNew = memo(() => {
  const ready = useUserStore((s) => s.isUserStateInit);
  const hasConversation = useUserStore((s) => s.isUserHasConversation);
  const createdAt = useUserStore((s) => s.userState?.createdAt);
  const seen = useUserStore(preferenceSelectors.seenWhatsNew);
  const updateGuideState = useUserStore((s) => s.updateGuideState);
  const business = useBusinessWhatsNewItems();
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;
    if (!ready || !business.ready) return;

    const allItems: WhatsNewItem[] = [...WHATS_NEW_ITEMS, ...business.items];
    const state = useUserStore.getState();
    const relevant = Object.fromEntries(
      allItems.map((item) => [item.slug, item.isRelevant(state)]),
    );
    const includeNewUsers = Object.fromEntries(
      allItems.filter((item) => item.includeNewUsers).map((item) => [item.slug, true]),
    );
    const registeredBefore = Object.fromEntries(
      allItems
        .filter((item) => item.registeredBefore !== undefined)
        .map((item) => [item.slug, item.registeredBefore as number]),
    );
    const decision = decideWhatsNew({
      createdAt,
      hasConversation,
      includeNewUsers,
      ready: true,
      registeredBefore,
      relevant,
      seen,
    });
    if (decision.show.length === 0 && decision.markSeen.length === 0) return;

    handled.current = true;
    const markSeen = (slugs: string[]) => {
      const current = preferenceSelectors.seenWhatsNew(useUserStore.getState());
      void updateGuideState({ whatsNew: [...new Set([...current, ...slugs])] });
    };

    if (decision.markSeen.length > 0) markSeen(decision.markSeen);
    if (decision.show.length === 0) return;

    const items = allItems.filter((item) => decision.show.includes(item.slug));
    openWhatsNewModal(items, () => markSeen(decision.show));
  }, [business.items, business.ready, createdAt, hasConversation, ready, seen, updateGuideState]);

  return null;
});

WhatsNew.displayName = 'WhatsNew';

export default WhatsNew;
