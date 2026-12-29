import { useEffect } from 'react';

import { useConversationStoreApi } from '@/features/Conversation/store';
import { aiAgentService } from '@/services/aiAgent';
import { pendingHeteroPermissionModeMetadata } from '@/store/chat/heteroPermissionMode';

/**
 * At most one prewarm request per this long while typing. A spare lives 60s
 * after its last request, so this keeps one alive without a request per key.
 */
export const HETERO_PREWARM_THROTTLE_MS = 20_000;

interface UseHeteroPrewarmOptions {
  agentId: string;
  /** The device a send would run on. */
  deviceId?: string;
  enabled: boolean;
  topicId?: string | null;
}

/**
 * Ask the device to start Claude Code before a send: once when the composer
 * of a device-run Claude Code conversation opens, then while the user types
 * (throttled). The next run claims it and skips Claude Code's start-up; a
 * request that fails changes nothing but that run's start-up time.
 *
 * Subscribes to the input outside React, so typing does not re-render the
 * composer.
 */
export const useHeteroPrewarm = ({
  agentId,
  deviceId,
  enabled,
  topicId,
}: UseHeteroPrewarmOptions) => {
  const storeApi = useConversationStoreApi();

  useEffect(() => {
    if (!enabled || !agentId || !deviceId) return;
    let lastSentAt = 0;
    const send = () => {
      lastSentAt = Date.now();
      aiAgentService
        .prewarmHeteroAgent({
          agentId,
          deviceId,
          // A new topic starts in the mode its chip shows, which only the composer knows.
          permissionMode: topicId
            ? undefined
            : pendingHeteroPermissionModeMetadata(agentId, 'claude-code').heteroPermissionMode,
          topicId: topicId ?? undefined,
        })
        .catch(() => {});
    };
    send();
    return storeApi.subscribe((state, previous) => {
      if (state.inputMessage === previous.inputMessage || !state.inputMessage.trim()) return;
      if (Date.now() - lastSentAt >= HETERO_PREWARM_THROTTLE_MS) send();
    });
  }, [agentId, deviceId, enabled, storeApi, topicId]);
};
