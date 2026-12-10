'use client';

import { createModal } from '@lobehub/ui';
import { memo, useEffect, useRef } from 'react';

<<<<<<< HEAD
import { useBusinessWhatsNewItems } from '@/business/client/hooks/useBusinessWhatsNewItems';
=======
>>>>>>> origin/main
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
  const seen = useUserStore(preferenceSelectors.seenWhatsNew);
  const updateGuideState = useUserStore((s) => s.updateGuideState);
<<<<<<< HEAD
  const business = useBusinessWhatsNewItems();
=======
>>>>>>> origin/main
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;
<<<<<<< HEAD
    if (!ready || !business.ready) return;

    const allItems: WhatsNewItem[] = [...WHATS_NEW_ITEMS, ...business.items];
    const state = useUserStore.getState();
    const relevant = Object.fromEntries(
      allItems.map((item) => [item.slug, item.isRelevant(state)]),
    );
    const includeNewUsers = Object.fromEntries(
      allItems.filter((item) => item.includeNewUsers).map((item) => [item.slug, true]),
    );
    const decision = decideWhatsNew({
      hasConversation,
      includeNewUsers,
      ready: true,
      relevant,
      seen,
    });
=======
    const state = useUserStore.getState();
    const relevant = Object.fromEntries(
      WHATS_NEW_ITEMS.map((item) => [item.slug, item.isRelevant(state)]),
    );
    const decision = decideWhatsNew({ hasConversation, ready, relevant, seen });
>>>>>>> origin/main
    if (decision.show.length === 0 && decision.markSeen.length === 0) return;

    handled.current = true;
    const markSeen = (slugs: string[]) => {
      const current = preferenceSelectors.seenWhatsNew(useUserStore.getState());
      void updateGuideState({ whatsNew: [...new Set([...current, ...slugs])] });
    };

    if (decision.markSeen.length > 0) markSeen(decision.markSeen);
    if (decision.show.length === 0) return;

<<<<<<< HEAD
    const items = allItems.filter((item) => decision.show.includes(item.slug));
    openWhatsNewModal(items, () => markSeen(decision.show));
  }, [business.items, business.ready, hasConversation, ready, seen, updateGuideState]);
=======
    const items = WHATS_NEW_ITEMS.filter((item) => decision.show.includes(item.slug));
    openWhatsNewModal(items, () => markSeen(decision.show));
  }, [hasConversation, ready, seen, updateGuideState]);
>>>>>>> origin/main

  return null;
});

WhatsNew.displayName = 'WhatsNew';

export default WhatsNew;
