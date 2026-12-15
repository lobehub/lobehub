import type { TopicCredentialRequest } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { createCreateCredModal } from '@/features/Settings/creds/features/CreateCredModal';
import {
  personalCredsApi,
  workspaceCredsApi,
} from '@/features/Settings/creds/features/useCredsApi';
import { refreshScopedCreds, useCredsForContext } from '@/hooks/useScopedCreds';
import { refreshTopicCredentialRequests } from '@/hooks/useTopicCredentialRequests';
import { useMarketAuth } from '@/layout/AuthProvider/MarketAuth';
import { vaultService } from '@/services/vault';

export type CredentialRequestAction = 'allow' | 'dismiss' | 'reopen' | 'revoke';

/** The cards posted under one reply: the message, or any message of its group. */
export const pickMessageRequests = (
  requests: TopicCredentialRequest[] | undefined,
  messageIds: string[],
) => (requests ?? []).filter((item) => !!item.messageId && messageIds.includes(item.messageId));

/**
 * The message an allow sends to have the agent carry on. It always waits for a fresh run: steered
 * into a run still going, it would reach a process whose environment was fixed before the keys
 * were allowed, and use up the message meant to start the run that has them.
 */
export const continueMessageParams = (message: string) => ({
  followUpMode: 'queue' as const,
  message,
  preserveComposer: true,
});

/**
 * What a credential card does: which of its keys the person already saved, saving one with its
 * name filled in, and answering the card. Allowing hands the keys to `onContinue`, which asks
 * the agent to carry on, as a Channel card does.
 */
export const useCredentialRequestCard = ({
  onContinue,
  request,
  topicId,
}: {
  onContinue: (keys: string[]) => void;
  request: TopicCredentialRequest;
  topicId: string;
}) => {
  const { t } = useTranslation('chat');
  const workspaceId = useActiveWorkspaceId();
  const { isAuthenticated, signIn } = useMarketAuth();
  const { data: creds } = useCredsForContext();
  const [pending, setPending] = useState<'allow' | 'dismiss' | 'revoke'>();

  // What a run here reads, as the vault menu lists it; the server checks again on allow.
  const saved = useMemo(() => new Set((creds ?? []).map((cred) => cred.key)), [creds]);

  const save = useCallback(
    async (key: string) => {
      // The vault lives in the Market account.
      if (!isAuthenticated && !(await signIn())) return;
      createCreateCredModal({
        credsApi: workspaceId ? workspaceCredsApi : personalCredsApi,
        kvPreset: { key, keys: [key], name: key },
        onSuccess: () => void refreshScopedCreds(),
        type: 'kv-env',
      });
    },
    [isAuthenticated, signIn, workspaceId],
  );

  const run = useCallback(
    async (action: CredentialRequestAction) => {
      setPending(action === 'reopen' ? 'dismiss' : action);
      try {
        if (action === 'allow' || action === 'revoke')
          await vaultService.decideCredentialRequest({
            allow: action === 'allow',
            requestId: request.id,
            topicId,
          });
        else
          await vaultService.dismissCredentialRequest({
            dismiss: action === 'dismiss',
            requestId: request.id,
            topicId,
          });
        await refreshTopicCredentialRequests(topicId);
        if (action === 'allow') onContinue(request.keys);
      } catch (error) {
        toast.error((error as Error)?.message || t('credentialRequest.failed'));
      } finally {
        setPending(undefined);
      }
    },
    [onContinue, request.id, request.keys, t, topicId],
  );

  return { pending, run, save, saved };
};
