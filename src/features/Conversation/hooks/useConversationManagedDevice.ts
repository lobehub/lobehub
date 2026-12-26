import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { useEffect, useRef, useState } from 'react';

import {
  consumeHydratedDraft,
  getDraftEntry,
  peekHydratedDraft,
} from '@/features/ChatInput/draftStorage';
import { useManagedDeviceActivity } from '@/features/WorkingDirectory/sources/useManagedDeviceActivity';
import { useManagedDeviceWake } from '@/features/WorkingDirectory/sources/useManagedDeviceWake';
import { resolveTargetDeviceId } from '@/helpers/agentWorkingDirectory';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useAnalytics } from '@/libs/analytics/client';
import { useAgentStore } from '@/store/agent';
import { chatConfigByIdSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';
import { getLocalFileTabId } from '@/store/chat/slices/portal/helpers';
import { useElectronStore } from '@/store/electron';
import { fileChatSelectors, useFileStore } from '@/store/file';

export interface ResolveConversationTargetDeviceParams {
  agencyConfig?: LobeAgentAgencyConfig;
  currentDeviceId?: string;
  isChatMode?: boolean;
  workspaceScoped?: boolean;
}

/**
 * Resolve the pinned device a conversation actually executes on.
 *
 * - Plain Chat Mode collapses execution to `{ kind: 'none' }`, so it never
 *   targets or wakes a device.
 * - `sandbox`, `none`, and `auto` do not pin a wakeable device (`auto` picks an
 *   online machine and never wakes a sleeping one).
 * - Topic-level device bindings are already folded into `agencyConfig` by
 *   `useEffectiveAgencyConfig(agentId, { topicId })`.
 */
export const resolveConversationTargetDeviceId = ({
  agencyConfig,
  currentDeviceId,
  isChatMode = false,
  workspaceScoped = false,
}: ResolveConversationTargetDeviceParams): string | undefined => {
  if (isChatMode) return undefined;
  const target = agencyConfig?.executionTarget;
  if (target !== 'device' && target !== 'local') return undefined;

  return resolveTargetDeviceId(agencyConfig, currentDeviceId, { workspaceScoped });
};

export interface ComposerIntentSnapshot {
  /**
   * True when `contextKey` had a stored draft at navigation time that has not
   * yet finished hydrating into `inputMessage`.
   */
  awaitingStoredDraft?: boolean;
  contextKey: string;
  hasAttachments: boolean;
  initialDraft: string;
  /**
   * Counts fresh typing / attachment gestures within `contextKey`. Scoped per
   * conversation so unserved typing in an unbound or still-loading conversation
   * never leaks into the next conversation the user opens.
   */
  intent: number;
  lastText: string;
}

/**
 * Decide whether composer state represents fresh user typing/attachment intent
 * in the current conversation, rather than an old draft hydrated on topic load.
 */
export const nextComposerWakeIntent = (
  prev: ComposerIntentSnapshot | undefined,
  current: {
    contextKey: string;
    hasAttachments: boolean;
    hasStoredDraft?: boolean;
    hydratedDraft?: string;
    inputMessage: string;
  },
): ComposerIntentSnapshot => {
  const trimmed = current.inputMessage.trim();
  if (!prev || prev.contextKey !== current.contextKey) {
    const hydrated = current.hydratedDraft?.trim();
    const landedHydrated = hydrated !== undefined && trimmed === hydrated;
    const awaitingStoredDraft = Boolean(current.hasStoredDraft && !landedHydrated);
    return {
      awaitingStoredDraft,
      contextKey: current.contextKey,
      hasAttachments: current.hasAttachments,
      initialDraft: hydrated ?? (current.hasStoredDraft ? '' : trimmed),
      intent: 0,
      lastText: trimmed,
    };
  }

  // Async draft restoration from `useChatInputDraft` lands one or more renders
  // after `contextKey` switches (often preceded by `cleanDocument()` emitting '').
  if (
    prev.awaitingStoredDraft ||
    (current.hydratedDraft !== undefined && trimmed === current.hydratedDraft.trim())
  ) {
    const hydrated = current.hydratedDraft?.trim();
    if (hydrated !== undefined && trimmed === hydrated) {
      return {
        ...prev,
        awaitingStoredDraft: false,
        hasAttachments: current.hasAttachments,
        initialDraft: trimmed,
        lastText: trimmed,
      };
    }
    if (trimmed.length === 0) {
      const attachedWhileWaiting = current.hasAttachments && !prev.hasAttachments;
      return {
        ...prev,
        hasAttachments: current.hasAttachments,
        intent: prev.intent + (attachedWhileWaiting ? 1 : 0),
        lastText: '',
      };
    }
  }

  const typedNewText =
    trimmed !== prev.lastText && trimmed.length > 0 && trimmed !== prev.initialDraft;
  const attached = current.hasAttachments && !prev.hasAttachments;
  // If the user cleared an old hydrated draft, any subsequent text is fresh typing.
  const initialDraft =
    trimmed.length === 0 && prev.initialDraft.length > 0 ? '' : prev.initialDraft;
  const intent = prev.intent + (typedNewText || attached ? 1 : 0);

  if (
    intent === prev.intent &&
    initialDraft === prev.initialDraft &&
    trimmed === prev.lastText &&
    current.hasAttachments === prev.hasAttachments &&
    !prev.awaitingStoredDraft
  ) {
    return prev;
  }

  return {
    ...prev,
    awaitingStoredDraft: false,
    hasAttachments: current.hasAttachments,
    initialDraft,
    intent,
    lastText: trimmed,
  };
};

/** Resolve the target device id for `agentId` + `topicId`, plus whether preferences settled. */
export const useConversationTargetDevice = (
  agentId: string | undefined,
  topicId: string | null | undefined,
) => {
  const { agencyConfig, isPreferenceLoading, workspaceScoped } = useEffectiveAgencyConfig(agentId, {
    topicId,
  });
  const isChatMode = useAgentStore((s) =>
    agentId ? chatConfigByIdSelectors.isChatModeById(agentId)(s) : false,
  );
  const currentDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);

  const deviceId = resolveConversationTargetDeviceId({
    agencyConfig,
    currentDeviceId,
    isChatMode,
    workspaceScoped,
  });

  return { deviceId, isPreferenceLoading };
};

/**
 * Pre-warm a sleeping managed cloud machine as soon as the user starts typing a
 * message or attaches context in `contextKey`, hiding cold-start latency behind
 * composition time without waking machines when merely browsing history.
 *
 * The composer observes the machine passively and asks for one wake per fresh
 * gesture: a tab left open after typing never re-wakes a machine that went back
 * to sleep, only the next keystroke does.
 */
export const useWakeManagedDeviceOnTyping = ({
  agentId,
  contextKey,
  inputMessage,
  topicId,
}: {
  agentId?: string;
  contextKey: string;
  inputMessage: string;
  topicId?: string | null;
}) => {
  const { deviceId, isPreferenceLoading } = useConversationTargetDevice(agentId, topicId);
  const fileCount = useFileStore((s) => fileChatSelectors.chatUploadFileList(contextKey)(s).length);
  const contextCount = useFileStore(
    (s) => fileChatSelectors.chatContextSelections(contextKey)(s).length,
  );
  const hasAttachments = fileCount > 0 || contextCount > 0;
  const { analytics } = useAnalytics();

  const snapshotRef = useRef<ComposerIntentSnapshot | undefined>(undefined);
  const [gesture, setGesture] = useState<{ contextKey: string; intent: number }>({
    contextKey,
    intent: 0,
  });

  useEffect(() => {
    const isNewContext = snapshotRef.current?.contextKey !== contextKey;
    const hydratedDraft = peekHydratedDraft(contextKey);
    const next = nextComposerWakeIntent(snapshotRef.current, {
      contextKey,
      hasAttachments,
      hasStoredDraft: isNewContext ? Boolean(getDraftEntry(contextKey)) : false,
      hydratedDraft,
      inputMessage,
    });
    if (hydratedDraft !== undefined && inputMessage.trim() === hydratedDraft) {
      consumeHydratedDraft(contextKey);
    }
    snapshotRef.current = next;
    setGesture((prev) =>
      prev.contextKey === next.contextKey && prev.intent === next.intent
        ? prev
        : { contextKey: next.contextKey, intent: next.intent },
    );
  }, [contextKey, hasAttachments, inputMessage]);

  const wake = useManagedDeviceWake(deviceId ?? '', { autoWake: false });
  const { retry: wakeDevice, sleeping: deviceSleeping, status: wakeStatus } = wake;
  const servedGestureRef = useRef<{ contextKey: string; intent: number }>({
    contextKey,
    intent: 0,
  });

  useEffect(() => {
    if (servedGestureRef.current.contextKey !== contextKey) {
      servedGestureRef.current = { contextKey, intent: 0 };
    }
    if (gesture.contextKey !== contextKey) return;
    if (gesture.intent === 0 || gesture.intent === servedGestureRef.current.intent) return;
    // Waking has a cost: wait until the member's device preference settles.
    if (isPreferenceLoading) return;
    if (!deviceId) {
      servedGestureRef.current = gesture;
      return;
    }
    if (wakeStatus === 'checking') return;

    servedGestureRef.current = gesture;
    if (!deviceSleeping) return;

    wakeDevice();
    try {
      analytics?.track({
        name: 'managed_device_prewarm_on_typing',
        properties: { spm: 'chat.composer.prewarm' },
      });
    } catch {
      // Analytics failure must never interrupt pre-warm.
    }
  }, [
    analytics,
    contextKey,
    deviceId,
    deviceSleeping,
    gesture,
    isPreferenceLoading,
    wakeDevice,
    wakeStatus,
  ]);

  return wake;
};

/**
 * Keep an online managed cloud machine awake while the user actively reads,
 * scrolls or types in the conversation, or holds unsaved remote file edits.
 */
export const useConversationManagedDeviceKeepAlive = ({
  agentId,
  topicId,
}: {
  agentId?: string;
  topicId?: string | null;
}) => {
  const { deviceId } = useConversationTargetDevice(agentId, topicId);
  const hasDirtyRemoteEdits = useChatStore((s) => {
    if (!deviceId) return false;
    const openFiles = chatPortalSelectors.openLocalFiles(s);
    return openFiles.some(
      (file) =>
        file.deviceId === deviceId &&
        chatPortalSelectors.localFileBuffer(getLocalFileTabId(file))(s) !== undefined,
    );
  });

  return useManagedDeviceActivity(deviceId, { holdWhileDirty: hasDirtyRemoteEdits });
};
