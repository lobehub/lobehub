import { ROUTED_ACCOUNT_ENV } from '@lobechat/heterogeneous-agents/quota';

interface RunAccountReporter {
  aiAgent: {
    reportHeteroRunAccount: {
      mutate: (input: { externalAccountId: string; operationId: string }) => Promise<unknown>;
    };
  };
}

export const reportRoutedAccount = (
  client: RunAccountReporter,
  operationId: string,
  env: Record<string, string | undefined> = process.env,
) => {
  const externalAccountId = env[ROUTED_ACCOUNT_ENV];
  if (!externalAccountId) return;
  void client.aiAgent.reportHeteroRunAccount
    .mutate({ externalAccountId, operationId })
    .catch(() => {});
};
