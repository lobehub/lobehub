import {
  AgentRuntimeError,
  AgentRuntimeErrorType,
  type LobeRuntimeAI,
  ModelRuntime,
  type ModelRuntimeHooks,
} from '@lobechat/model-runtime';
import { ChatErrorType } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import { getManagedChatModelIds } from '@/envs/managedChat';

import { MANAGED_CHAT_PROVIDER } from './catalog';
import { takeManagedChatRequest } from './quota';

export const createManagedChatRuntime = (
  db: LobeChatDatabase,
  userId: string,
  provider: string,
  hooks?: ModelRuntimeHooks,
) => {
  if (provider !== MANAGED_CHAT_PROVIDER) {
    throw AgentRuntimeError.createError(ChatErrorType.Forbidden, {
      message: 'This provider is not available on this site.',
    });
  }

  const apiKey = process.env.HYX_CHAT_API_KEY?.trim();
  const modelIds = getManagedChatModelIds();
  if (!apiKey || modelIds.length === 0) {
    throw AgentRuntimeError.createError(ChatErrorType.ServiceUnavailable, {
      message: 'Managed chat is missing its server configuration.',
    });
  }

  const upstream = ModelRuntime.createProviderRuntime(MANAGED_CHAT_PROVIDER, {
    apiKey,
    baseURL: process.env.HYX_CHAT_BASE_URL?.trim() || 'https://api.openai.com/v1',
    maxRetries: 0,
  });
  const beforeRequest = async (model: string) => {
    if (!modelIds.includes(model)) {
      throw AgentRuntimeError.createError(ChatErrorType.Forbidden, {
        message: 'This model is not available on this site.',
      });
    }

    if (!(await takeManagedChatRequest(db, userId))) {
      throw AgentRuntimeError.createError(AgentRuntimeErrorType.InsufficientQuota, {
        message: 'Your chat quota is exhausted. Contact the site administrator.',
      });
    }
  };

  const runtime: LobeRuntimeAI = {
    ...(upstream.chat && {
      chat: async (payload, options) => {
        await beforeRequest(payload.model);
        return upstream.chat!(
          {
            ...payload,
            deploymentName: undefined,
            mockResponse: false,
            n: 1,
            provider: MANAGED_CHAT_PROVIDER,
          },
          options,
        );
      },
    }),
    ...(upstream.generateObject && {
      generateObject: async (payload, options) => {
        await beforeRequest(payload.model);
        return upstream.generateObject!(payload, options);
      },
    }),
    models: async () => modelIds.map((id) => ({ id })),
  };

  return new ModelRuntime(runtime, hooks);
};
