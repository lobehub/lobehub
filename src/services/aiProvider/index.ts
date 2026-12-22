import { lambdaClient } from '@/libs/trpc/client';
import {
  type AiProviderDetailItem,
  type AiProviderRuntimeState,
  type AiProviderSortMap,
  type CreateAiProviderParams,
  type UpdateAiProviderConfigParams,
} from '@/types/aiProvider';

export class AiProviderService {
  /**
   * Run the server-side connectivity check. Without `model`, a provider whose card sets
   * `settings.checkMode: 'credentials'` verifies its key through the runtime credential
   * check instead of a chat request.
   */
  checkProviderConnectivity = async (id: string, model?: string) => {
    return lambdaClient.aiProvider.checkProviderConnectivity.mutate({ id, model });
  };

  createAiProvider = async (params: CreateAiProviderParams) => {
    return lambdaClient.aiProvider.createAiProvider.mutate(params);
  };

  getAiProviderList = async () => {
    return lambdaClient.aiProvider.getAiProviderList.query();
  };

  getAiProviderById = async (id: string): Promise<AiProviderDetailItem | undefined> => {
    return lambdaClient.aiProvider.getAiProviderById.query({ id });
  };

  toggleProviderEnabled = async (id: string, enabled: boolean) => {
    return lambdaClient.aiProvider.toggleProviderEnabled.mutate({ enabled, id });
  };

  updateAiProvider = async (id: string, value: any) => {
    return lambdaClient.aiProvider.updateAiProvider.mutate({ id, value });
  };

  updateAiProviderConfig = async (id: string, value: UpdateAiProviderConfigParams) => {
    return lambdaClient.aiProvider.updateAiProviderConfig.mutate({ id, value });
  };

  updateAiProviderOrder = async (items: AiProviderSortMap[]) => {
    return lambdaClient.aiProvider.updateAiProviderOrder.mutate({ sortMap: items });
  };

  deleteAiProvider = async (id: string) => {
    return lambdaClient.aiProvider.removeAiProvider.mutate({ id });
  };

  getAiProviderRuntimeState = async (isLogin?: boolean): Promise<AiProviderRuntimeState> => {
    return lambdaClient.aiProvider.getAiProviderRuntimeState.query({ isLogin });
  };

  getLobeBaseOAuthConfig = async () => {
    return lambdaClient.aiProvider.getLobeBaseOAuthConfig.query();
  };

  exchangeLobeBaseOAuthCode = async (params: {
    callbackUrl: string;
    code: string;
    codeVerifier: string;
  }) => {
    return lambdaClient.aiProvider.exchangeLobeBaseOAuthCode.mutate(params);
  };
}

export const aiProviderService = new AiProviderService();
