import { Editor } from '@lobehub/editor/react';
import { confirmModal } from '@lobehub/ui';
import { useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { analyticsClient } from '@/libs/analytics/client';
import { getGatewayMux } from '@/store/chat/slices/agentRun/actions/transports/gateway/muxRegistry';
import { useDocumentStore } from '@/store/document';
import { registerPageCollab } from '@/store/document/collabRegistry';
import { pageActions } from '@/store/page';
import { getServerConfigStoreState } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { labPreferSelectors, userProfileSelectors } from '@/store/user/selectors';

import { usePageEditorStore, useStoreApi } from '../store';
import { dropOutgrownRoom } from './dropOutgrownRoom';
import { getLoroCollab } from './loroCollab';
import { loroServiceOf } from './loroService';
import { keepOfflineEdits, restoreOfflineEdits, takeOfflineEdits } from './offlineEdits';
import { getPresenceColor, type PresenceAwarenessData } from './presence';
import { PAGE_ROOM_UNREADABLE_CODE, PageCollabProvider } from './provider';
import { reopenOnStoredBody } from './reopenOnStoredBody';
import { restoreOfflineEditsToStoredBody } from './restoreToStoredBody';
import {
  markRoomTooLarge,
  markRoomUnreadable,
  noteRoomReset,
  useRoomFallback,
} from './roomFallback';
import { applyRoomRefusal, applyRoomSizeBlocked, applyRoomStatus } from './roomStatus';
import { usePresenceColor } from './usePresenceColor';
import { useTabAway } from './useTabAway';
import { whenBodyFilled } from './whenBodyFilled';

const PAGE_META_KEY = 'meta';

// The page list reads the DB row, which the room projects ~2s after a change.
// ponytail: fixed delay, push the projected title over resource events if it lags.
const PAGE_LIST_REFRESH_DELAY_MS = 3000;

const BODY_FILL_TIMEOUT_MS = 500;

const MAX_AWARENESS_AVATAR_LENGTH = 512;

// Deployment-static config, read once like the gateway transport does. Rooms
// exist only where the server enables page collaboration (LobeHub Cloud).
const readGatewayUrl = () => {
  const serverConfig = getServerConfigStoreState()?.serverConfig;
  return serverConfig?.agentGatewayUrl && serverConfig.enableWorkspacePageCollab
    ? serverConfig.agentGatewayUrl
    : undefined;
};

export const usePageCollabAvailable = () => !!readGatewayUrl();

const readLargeDocument = () =>
  getServerConfigStoreState()?.featureFlags?.enableLargeDocument === true;

export const usePageCollabEnabled = () => {
  const labEnabled = useUserStore(labPreferSelectors.enablePageCollab);
  const available = usePageCollabAvailable();
  return labEnabled && available;
};

/**
 * Whether this document edits through a room. Only workspace pages do: a
 * personal page has a single editor, so a room adds nothing but its costs. A
 * SKILL.md saves its frontmatter alongside the body over HTTP, so it never joins
 * one, which carries the body alone.
 */
export const usePageCollabEligible = (documentId: string | undefined) => {
  const isSkillMarkdown = useDocumentStore((s) =>
    documentId ? s.documents[documentId]?.contentFormat === 'skillMarkdown' : false,
  );
  const isPersonalPage = useDocumentStore((s) => {
    const document = documentId ? s.documentDetailMap[documentId]?.document : undefined;
    return !!document && !document.workspaceId;
  });
  // A page whose room is unreadable or too large stays on its stored body.
  const fallback = useRoomFallback(documentId);
  return usePageCollabEnabled() && !!documentId && !isSkillMarkdown && !isPersonalPage && !fallback;
};

export const usePageCollab = (documentId: string | undefined, onReset?: () => void) => {
  const { t } = useTranslation('file');
  const storeApi = useStoreApi();
  const enabled = usePageCollabEligible(documentId);
  const gatewayUrl = readGatewayUrl();
  const username = useUserStore(userProfileSelectors.displayUserName);
  const userId = useUserStore(userProfileSelectors.userId);
  const avatar = useUserStore(userProfileSelectors.userAvatar);
  const away = useTabAway();
  const docLoaded = useDocumentStore((s) => (documentId ? !!s.documents[documentId] : false));
  const setDocumentCollab = useDocumentStore((s) => s.setDocumentCollab);
  const collabStatus = usePageEditorStore((s) => s.collab?.status);

  const session = useMemo(() => {
    // The page editor waits for Loro before it mounts (`useLoroCollab`); without it
    // the page stays on its stored body.
    const loro = getLoroCollab();
    if (!enabled || !gatewayUrl || !loro) return undefined;

    const doc = new loro.LoroDoc();
    const awareness = new loro.LoroAwareness(doc.peerIdStr);
    let stopBodyWait: (() => void) | undefined;
    const setCollab = (
      next: Partial<NonNullable<ReturnType<typeof storeApi.getState>['collab']>>,
    ) =>
      storeApi.setState((state) => ({
        collab: { access: 'edit', pending: 0, status: 'connecting', ...state.collab, ...next },
      }));

    const getCollab = () => storeApi.getState().collab;
    // The room stores what it holds and closes; every member goes on alone.
    const dropRoom = () => void dropOutgrownRoom(documentId!, { getCollab, setCollab });

    const provider = new PageCollabProvider(
      documentId!,
      doc,
      awareness,
      getGatewayMux({ gatewayUrl }),
      {
        onAccess: (access) => setCollab({ access }),
        onBlocked: (blocked) =>
          applyRoomRefusal(blocked, {
            dropRoom,
            getCollab,
            // Offered again once the page reopens on its stored body.
            keepOfflineEdits: () =>
              keepOfflineEdits(documentId!, storeApi.getState().editor, provider.pendingCount),
            largeDocument: readLargeDocument(),
            // Leaving the room tears this session down; the page reopens on its
            // stored body, which saves under the edit lock.
            leaveRoom: () => markRoomTooLarge(documentId!),
            reopenOnStoredBody: () => void reopenOnStoredBody(documentId!),
            setCollab,
          }),
        onCapacity: (capacity) => setCollab({ capacity }),
        onLocalEdit: () => {
          if (!storeApi.getState().collab?.edited) setCollab({ edited: true });
        },
        onPendingChange: (pending) => setCollab({ pending }),
        onSize: (size) => {
          useDocumentStore.getState().setDocumentSize(documentId!, size);
          // The room takes no edit past the grace: the page leaves it to be trimmed alone.
          applyRoomSizeBlocked(size.state === 'blocked', {
            dropRoom,
            largeDocument: readLargeDocument(),
            setCollab,
          });
        },
        onSizeBlocked: () =>
          applyRoomSizeBlocked(true, { dropRoom, largeDocument: readLargeDocument(), setCollab }),
        onReset: () => {
          keepOfflineEdits(documentId!, storeApi.getState().editor, provider.pendingCount);
          // A room that keeps sending the page back to the start would remount it forever.
          if (noteRoomReset(documentId!)) onReset?.();
        },
        onFailure: ({ code, elapsedMs }) => {
          void analyticsClient.track({
            name: 'page_collab_sync_failed',
            properties: { code, elapsed_ms: elapsedMs },
          });
          // Rejoining cannot help: the page reopens on its stored body.
          if (code === PAGE_ROOM_UNREADABLE_CODE) markRoomUnreadable(documentId!);
        },
        onStatus: (status) =>
          applyRoomStatus(status, {
            getCollab: () => storeApi.getState().collab,
            setCollab,
            waitForBody: () => {
              stopBodyWait ??= whenBodyFilled(
                storeApi.getState().editor?.getLexicalEditor(),
                BODY_FILL_TIMEOUT_MS,
                () => setCollab({ bodyReady: true }),
              );
            },
          }),
      },
    );
    // The previous page's session state is still in the store at this point.
    setCollab({ bodyReady: false, retry: () => provider.retry(), status: 'connecting' });

    return {
      awareness,
      doc,
      joinedAt: Date.now(),
      plugin: loro.ReactLoroPlugin,
      provider,
      stopBodyWait: () => stopBodyWait?.(),
    };
  }, [enabled, gatewayUrl, documentId, storeApi, onReset]);

  useEffect(() => {
    if (!session) return;
    return () => {
      session.stopBodyWait();
      session.provider.destroy();
      storeApi.setState({ collab: undefined });
    };
  }, [session, storeApi]);

  useEffect(() => {
    if (!session || !documentId || !docLoaded) return;
    setDocumentCollab(documentId, true);
    session.provider.connect();
    const unregister = registerPageCollab(documentId, session.provider);
    return () => {
      unregister();
      setDocumentCollab(documentId, false);
    };
  }, [session, documentId, docLoaded, setDocumentCollab]);

  useEffect(() => {
    if (!session) return;
    const meta = session.doc.getMap(PAGE_META_KEY);
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;

    const unobserve = meta.subscribe((event) => {
      if (event.by === 'local') return;
      const title = meta.get('title');
      if (typeof title !== 'string') return;
      const { emoji, syncMeta } = storeApi.getState();
      syncMeta(title, emoji);
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(
        () => void pageActions.refreshDocuments(),
        PAGE_LIST_REFRESH_DELAY_MS,
      );
    });

    // The commit is what the binding sends to the room.
    const unsubscribe = storeApi.subscribe((state, prev) => {
      if (state.title === prev.title || !state.isMetaDirty || state.title === undefined) return;
      if (meta.get('title') === state.title) return;
      meta.set('title', state.title);
      session.doc.commit();
    });

    return () => {
      clearTimeout(refreshTimer);
      unobserve();
      unsubscribe();
    };
  }, [session, storeApi]);

  useEffect(() => {
    if (!session || !documentId || collabStatus !== 'synced') return;
    const snapshot = takeOfflineEdits(documentId);
    if (!snapshot) return;

    confirmModal({
      cancelText: t('pageEditor.collab.offlineRestore.discard'),
      content: t('pageEditor.collab.offlineRestore.content'),
      okText: t('pageEditor.collab.offlineRestore.restore'),
      onOk: () => {
        restoreOfflineEdits(storeApi.getState().editor, snapshot);
      },
      title: t('pageEditor.collab.offlineRestore.title'),
    });
  }, [session, documentId, collabStatus, storeApi, t]);

  // A page refused while it rejoined went on alone (single-writer) with the edits
  // the room never took kept: offered on its stored body. The editor is read when
  // they are taken back, since the page remounts its editor when it leaves the room.
  const fallback = useRoomFallback(documentId);
  useEffect(() => {
    if (fallback !== 'too_large' || !documentId || !docLoaded) return;
    const snapshot = takeOfflineEdits(documentId);
    if (!snapshot) return;

    confirmModal({
      cancelText: t('pageEditor.collab.offlineRestore.discard'),
      content: t('pageEditor.collab.offlineRestore.content'),
      okText: t('pageEditor.collab.offlineRestore.restore'),
      onOk: () => {
        restoreOfflineEditsToStoredBody(documentId, storeApi.getState().editor, snapshot);
      },
      title: t('pageEditor.collab.offlineRestore.title'),
    });
  }, [fallback, documentId, docLoaded, storeApi, t]);

  // Awareness is re-sent on every cursor move, so an inline data-URI avatar stays local.
  const awarenessData = useMemo<PresenceAwarenessData>(
    () => ({
      avatar: avatar && avatar.length <= MAX_AWARENESS_AVATAR_LENGTH ? avatar : undefined,
      joinedAt: session?.joinedAt,
      userId,
    }),
    [avatar, session, userId],
  );
  const cursorColor = userId ? getPresenceColor(userId) : undefined;

  // Not a plugin prop: a new prop object remounts the Loro plugin mid-session.
  useEffect(() => {
    const awareness = session?.awareness;
    const local = awareness?.getLocalState();
    if (!awareness || !local) return;
    awareness.setLocalState({ ...local, awarenessData: { ...awarenessData, away } });
  }, [session, away, awarenessData]);

  const getCursors = useCallback(
    () => loroServiceOf(storeApi.getState().editor)?.getState()?.cursors,
    [storeApi],
  );
  usePresenceColor({
    awareness: session?.awareness,
    clientId: session?.doc.peerIdStr,
    getCursors,
    joinedAt: session?.joinedAt,
    userId,
  });

  return useMemo(() => {
    if (!session) return undefined;
    return Editor.withProps(session.plugin, {
      awareness: session.awareness,
      awarenessData: { ...awarenessData },
      cursorColor,
      doc: session.doc,
      id: 'page',
      providerFactory: () => session.provider,
      // The server seeds every Loro room from the stored page.
      shouldBootstrap: false,
      username,
    });
  }, [session, username, awarenessData, cursorColor]);
};
