'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useLocation, useParams, useSearchParams } from 'react-router';

import { useResolvedAgentRouteId } from '@/features/AgentRoute/useResolvedAgentRouteId';
import {
  CHAT_MODEL_QUERY,
  CHAT_PROVIDER_QUERY,
} from '@/features/ChatInput/modelDeepLink/resolveChatModelDeepLink';
import { useConversationStore } from '@/features/Conversation';
import { useConversationResourceAccess } from '@/features/Conversation/hooks/useConversationResourceAccess';
import { isOnRouteTopic } from '@/features/Conversation/utils/isOnRouteTopic';
import {
  consumeUrlMessageSend,
  isUrlMessageSendRequested,
} from '@/features/Conversation/utils/urlMessageSend';
import { overlayCaptureUploadPool } from '@/features/Electron/ScreenCapture/overlayCaptureUploadPool';
import { canConsumePendingOverlayDispatch } from '@/features/Electron/ScreenCapture/overlayDispatch';
import { useOverlayDispatchStore } from '@/features/Electron/ScreenCapture/overlayDispatchStore';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';
import type { UploadFileItem } from '@/types/files/upload';

import { resolveRouteAgentId } from './routeAgentId';

/**
 * MessageFromUrl
 *
 * Handles deferred sends that must wait for the current agent conversation to
 * finish switching and initializing before calling `sendMessage`.
 *
 * A `?message=` the app opened itself (see `buildAgentSendMessagePath`) is sent; any
 * other `?message=` link only fills the composer and waits for the user.
 */
const MessageFromUrl = () => {
  const [sendMessage, context, messagesInit, editor, updateInputMessage] = useConversationStore(
    (s) => [s.sendMessage, s.context, s.messagesInit, s.editor, s.updateInputMessage],
  );
  const agentId = context.agentId;
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const { aid: routeAid, topicId: routeTopicId } = useParams<{
    aid?: string;
    topicId?: string;
  }>();
  const isAgentConfigLoading = useAgentStore(agentSelectors.isAgentConfigLoading);
  const { allowed: canCreate } = usePermission('create_content');
  const { allowed: canEdit } = usePermission('edit_own_content');
  // Per-resource General access: view-only members must not auto-send into a
  // shared agent, whatever the URL says. Wait for the settled value — the
  // permissive loading default would otherwise let the send race through.
  const { canUseResource, isAccessLoading } = useConversationResourceAccess();
  const [pendingDispatch, clearPendingDispatch] = useOverlayDispatchStore((s) => [
    s.pendingDispatch,
    s.clearPendingDispatch,
  ]);

  const isPopupRoute = location.pathname?.startsWith('/popup/');
  // Only resolve slug aliases in popup windows where AgentIdSync is not mounted
  // to rewrite `/agent/<slug>` to `/agent/<realId>`.
  const { agentId: resolvedPopupAgentId } = useResolvedAgentRouteId(
    isPopupRoute ? routeAid : undefined,
  );

  const routeAgentId = useMemo(
    () =>
      resolveRouteAgentId({
        pathname: location.pathname,
        resolvedAgentId: resolvedPopupAgentId,
        routeAid,
      }),
    [location.pathname, resolvedPopupAgentId, routeAid],
  );

  // Track last processed (agentId, message) to prevent duplicate sends on re-render,
  // while still allowing sending when navigating to a different agent (or message).
  const lastProcessedSignatureRef = useRef<string | null>(null);
  const lastProcessedOverlayDispatchIdRef = useRef<string | null>(null);

  useEffect(() => {
    const message = searchParams.get('message');
    if (!message) return;
    if (!canCreate) return;
    // `ModelFromUrl` picks the conversation model first; sending now would
    // start the topic on the default model.
    if (searchParams.has(CHAT_MODEL_QUERY) || searchParams.has(CHAT_PROVIDER_QUERY)) return;

    // Wait for agentId to be available before sending
    if (!agentId) return;

    // During agent switching, URL/searchParams may update before ConversationStore context updates.
    // Only consume the param when the route agentId matches the ConversationStore agentId.
    if (routeAgentId && routeAgentId !== agentId) return;
    // Likewise wait for the topic the URL names, or the send starts a new one.
    if (!isOnRouteTopic(routeTopicId, context.topicId)) return;

    // Ensure required agent info is loaded before consuming the param.
    // For existing conversations (topicId exists), also wait until messages are initialized
    // to avoid sending during skeleton fetch states.
    const isNewConversation = !context.topicId;
    const isReady = !isAgentConfigLoading && (isNewConversation || messagesInit);
    if (!isReady) return;

    if (isAccessLoading) return;

    const shouldSend = isUrlMessageSendRequested(agentId, message);
    // A message that only fills the composer needs the editor mounted.
    if (!shouldSend && canUseResource && !editor) return;

    // A draft and a send of the same text are different events: a link that
    // filled the composer must not swallow a later in-app send of that text.
    const signature = `${agentId}::${shouldSend ? 'send' : 'draft'}::${message}`;
    if (lastProcessedSignatureRef.current === signature) return;
    lastProcessedSignatureRef.current = signature;

    // Use functional update to safely remove message param without affecting other params
    setSearchParams(
      (prev) => {
        const newParams = new URLSearchParams(prev);
        newParams.delete('message');
        return newParams;
      },
      { replace: true },
    );

    consumeUrlMessageSend(agentId, message);

    // View-only: consume the param (so it doesn't linger in the URL) but
    // never send.
    if (!canUseResource) return;

    if (shouldSend) {
      sendMessage({ message });
      return;
    }

    if (!editor) return;
    // setDocument alone does not fire the change handler that keeps
    // inputMessage in sync, so Send would stay disabled without the update.
    editor.setDocument('markdown', message);
    updateInputMessage(message);
    editor.focus();
  }, [
    searchParams,
    setSearchParams,
    sendMessage,
    editor,
    updateInputMessage,
    agentId,
    canCreate,
    canUseResource,
    isAccessLoading,
    context.topicId,
    isAgentConfigLoading,
    messagesInit,
    routeAgentId,
    routeTopicId,
  ]);

  useEffect(() => {
    if (!pendingDispatch) return;
    if (!canCreate) return;
    if (isAccessLoading) return;

    if (
      !canConsumePendingOverlayDispatch({
        agentId,
        isAgentConfigLoading,
        messagesInit,
        pendingDispatch,
        routeAgentId,
        topicId: context.topicId,
      })
    ) {
      return;
    }

    if (lastProcessedOverlayDispatchIdRef.current === pendingDispatch.dispatchId) return;
    lastProcessedOverlayDispatchIdRef.current = pendingDispatch.dispatchId;

    // View-only: drop the parked dispatch instead of sending / writing config.
    if (!canUseResource) {
      const { captureIds, dispatchId } = pendingDispatch;
      for (const captureId of captureIds) overlayCaptureUploadPool.remove(captureId);
      clearPendingDispatch(dispatchId);
      return;
    }

    const { captureIds, modelId, prompt, provider } = pendingDispatch;
    const captureEntries = captureIds
      .map((id) => ({ entry: overlayCaptureUploadPool.get(id), id }))
      .filter((x): x is { entry: NonNullable<typeof x.entry>; id: string } => !!x.entry);

    void (async () => {
      try {
        if (canEdit && modelId && provider) {
          const agentState = useAgentStore.getState();
          const currentModel = agentByIdSelectors.getAgentModelById(agentId!)(agentState);
          const currentProvider = agentByIdSelectors.getAgentModelProviderById(agentId!)(
            agentState,
          );
          if (currentModel !== modelId || currentProvider !== provider) {
            await agentState.updateAgentConfigById(agentId!, { model: modelId, provider });
          }
        }

        const resolved = await Promise.all(captureEntries.map(({ entry }) => entry.promise));
        const overlayFiles = resolved.filter((item): item is UploadFileItem => !!item);

        if (!prompt && overlayFiles.length === 0) return;

        await sendMessage({ files: overlayFiles, message: prompt });
      } finally {
        for (const { id } of captureEntries) overlayCaptureUploadPool.remove(id);
        clearPendingDispatch(pendingDispatch.dispatchId);
      }
    })();
  }, [
    agentId,
    canCreate,
    canEdit,
    canUseResource,
    clearPendingDispatch,
    context.topicId,
    isAccessLoading,
    isAgentConfigLoading,
    messagesInit,
    pendingDispatch,
    routeAgentId,
    sendMessage,
  ]);

  return null;
};

export default MessageFromUrl;
