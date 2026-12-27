'use client';

import { useEffect, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router';

import { useConversationStore } from '@/features/Conversation';
import { useConversationResourceAccess } from '@/features/Conversation/hooks/useConversationResourceAccess';
import { isOnRouteTopic } from '@/features/Conversation/utils/isOnRouteTopic';
import { usePermission } from '@/hooks/usePermission';

/**
 * MessageFromUrl
 *
 * Handles `?message=` on a group conversation URL: the text fills the composer
 * and waits for the user to press Send. Nothing in the app opens a group with
 * a message to send (see `urlMessageSend` for the agent counterpart).
 */
const MessageFromUrl = () => {
  const [agentId, topicId, editor, updateInputMessage] = useConversationStore((s) => [
    s.context.agentId,
    s.context.topicId,
    s.editor,
    s.updateInputMessage,
  ]);
  const { topicId: routeTopicId } = useParams<{ topicId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { allowed: canCreate } = usePermission('create_content');
  // Per-resource General access: view-only members must not auto-send into a
  // shared group, whatever the URL says. Wait for the settled value — the
  // permissive loading default would otherwise let the send race through.
  const { canUseResource, isAccessLoading } = useConversationResourceAccess();

  // Track if we've processed the initial message to prevent duplicate sends
  const hasProcessedRef = useRef(false);

  useEffect(() => {
    // Only process once
    if (hasProcessedRef.current) return;

    const message = searchParams.get('message');
    if (!message) return;

    // Wait for agentId to be available
    if (!agentId) return;
    // A topic URL's message belongs to that topic; sending before the
    // conversation has switched to it would start a new topic instead.
    if (!isOnRouteTopic(routeTopicId, topicId)) return;

    if (!canCreate) return;
    if (isAccessLoading) return;

    // Filling the composer needs the editor mounted.
    if (canUseResource && !editor) return;

    hasProcessedRef.current = true;

    // Use functional update to safely remove message param without affecting other params
    setSearchParams(
      (prev) => {
        const newParams = new URLSearchParams(prev);
        newParams.delete('message');
        return newParams;
      },
      { replace: true },
    );

    // View-only: consume the param (so it doesn't linger in the URL), leave the composer alone.
    if (!canUseResource) return;

    if (!editor) return;
    // setDocument alone does not fire the change handler that keeps
    // inputMessage in sync, so Send would stay disabled without the update.
    editor.setDocument('markdown', message);
    updateInputMessage(message);
    editor.focus();
  }, [
    searchParams,
    setSearchParams,
    editor,
    updateInputMessage,
    agentId,
    canCreate,
    canUseResource,
    isAccessLoading,
    routeTopicId,
    topicId,
  ]);

  return null;
};

export default MessageFromUrl;
