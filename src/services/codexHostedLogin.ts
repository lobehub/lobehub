import { lambdaClient } from '@/libs/trpc/client';

class CodexHostedLoginService {
  /** With a device, also which login a Codex run of this person uses there. */
  getStatus = (params: { agentId?: string; deviceId?: string } = {}) =>
    lambdaClient.codexHostedLogin.status.query(params);

  poll = (deviceCode: string) => lambdaClient.codexHostedLogin.poll.mutate({ deviceCode });

  signOut = () => lambdaClient.codexHostedLogin.signOut.mutate();

  start = () => lambdaClient.codexHostedLogin.start.mutate();
}

export const codexHostedLoginService = new CodexHostedLoginService();
