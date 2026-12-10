import { lambdaClient } from '@/libs/trpc/client';

/** The secure-form link a bot run sends for a credential. Never carries a value. */
class CredsInputRequestService {
  get = async (token: string) => lambdaClient.credsInputRequest.get.query({ token });

  complete = async (token: string) => lambdaClient.credsInputRequest.complete.mutate({ token });
}

export const credsInputRequestService = new CredsInputRequestService();
