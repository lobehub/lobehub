import { lambdaClient } from '@/libs/trpc/client';

/** Credential cards external agent runs posted in a conversation (`lh vault request`). */
class VaultService {
  listCredentialRequests = (topicId: string) =>
    lambdaClient.vault.listCredentialRequests.query({ topicId });

  decideCredentialRequest = (params: { allow: boolean; requestId: string; topicId: string }) =>
    lambdaClient.vault.decideCredentialRequest.mutate(params);

  dismissCredentialRequest = (params: { dismiss: boolean; requestId: string; topicId: string }) =>
    lambdaClient.vault.dismissCredentialRequest.mutate(params);
}

export const vaultService = new VaultService();
