import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { useEffect, useRef, useState } from 'react';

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
  contextKey: string;
  hasAttachments: boolean;
  initialDraft: string;
  /**
   * Counts fresh typing / attachment gestures across every conversation this
   * composer has shown. Each step is one request to pre-warm; nothing is latched,
   * so a machine that falls asleep again is only woken by the next gesture.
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
  current: { contextKey: string; hasAttachments: boolean; inputMessage: string },
): ComposerIntentSnapshot => {
  const trimmed = current.inputMessage.trim();
  if (!prev || prev.contextKey !== current.contextKey) {
    return {
      contextKey: current.contextKey,
      hasAttachments: current.hasAttachments,
      initialDraft: trimmed,
      intent: (prev?.intent ?? 0) + (current.hasAttachments ? 1 : 0),
      lastText: trimmed,
    };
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
    current.hasAttachments === prev.hasAttachments
  ) {
    return prev;
  }

  return {
    ...prev,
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
  const [intent, setIntent] = useState(0);

  useEffect(() => {
    const next = nextComposerWakeIntent(snapshotRef.current, {
      contextKey,
      hasAttachments,
      inputMessage,
    });
    snapshotRef.current = next;
    setIntent(next.intent);
  }, [contextKey, hasAttachments, inputMessage]);

  const wake = useManagedDeviceWake(deviceId ?? '', { autoWake: false });
  const { retry: wakeDevice, sleeping: deviceSleeping, status: wakeStatus } = wake;
  const servedIntentRef = useRef(0);

  useEffect(() => {
    if (intent === 0 || intent === servedIntentRef.current) return;
    // Waking has a cost: wait until the member's device preference and the
    // server's view of the machine are both known before deciding.
    if (isPreferenceLoading || !deviceId || wakeStatus === 'checking') return;

    servedIntentRef.current = intent;
    if (!deviceSleeping) return;

    wakeDevice();
    analytics?.track({
      name: 'managed_device_prewarm_on_typing',
      properties: { deviceId, spm: 'chat.composer.prewarm' },
    });
  }, [analytics, deviceId, deviceSleeping, intent, isPreferenceLoading, wakeDevice, wakeStatus]);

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
