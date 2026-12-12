import { lambdaClient } from '@/libs/trpc/client';

/**
 * The Feishu CLI connector's device flows (create the app, then authorize it)
 * and the user's personal connection, which a workspace's connector list does
 * not include.
 */
class FeishuCliConnectorService {
  appBegin = async () => lambdaClient.connector.feishuCliAppBegin.mutate();

  appPoll = async (params: Parameters<typeof lambdaClient.connector.feishuCliAppPoll.query>[0]) =>
    lambdaClient.connector.feishuCliAppPoll.query(params);

  userBegin = async () => lambdaClient.connector.feishuCliUserBegin.mutate();

  userPoll = async (params: Parameters<typeof lambdaClient.connector.feishuCliUserPoll.query>[0]) =>
    lambdaClient.connector.feishuCliUserPoll.query(params);

  status = async () => lambdaClient.connector.feishuCliStatus.query();

  disconnect = async () => lambdaClient.connector.feishuCliDisconnect.mutate();
}

export const feishuCliConnectorService = new FeishuCliConnectorService();
