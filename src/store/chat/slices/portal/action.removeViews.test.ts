import { describe, expect, it } from 'vitest';

import { useChatStore } from '@/store/chat';

import { PortalViewType } from './initialState';

describe('removeDocumentViews', () => {
  it('removes deleted documents throughout the stack and preserves other views in order', () => {
    const chat = useChatStore.getState();
    chat.openDocument('index');
    chat.pushPortalView({ type: PortalViewType.Notebook });
    chat.openDocument('asset');
    chat.pushPortalView({ type: PortalViewType.Home });
    chat.openDocument('other');

    chat.removeDocumentViews(new Set(['index', 'asset']));

    expect(useChatStore.getState().portalStack).toEqual([
      { type: PortalViewType.Notebook },
      { type: PortalViewType.Home },
      { documentId: 'other', type: PortalViewType.Document },
    ]);
    expect(useChatStore.getState().showPortal).toBe(true);
  });

  it('closes the portal when the deleted document was its only view', () => {
    const chat = useChatStore.getState();
    chat.openDocument('index');
    chat.removeDocumentViews(new Set(['index']));

    expect(useChatStore.getState().portalStack).toEqual([]);
    expect(useChatStore.getState().showPortal).toBe(false);
  });
});
