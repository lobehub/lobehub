import { ENABLE_BUSINESS_FEATURES } from '@lobechat/business-const';
import { parseToolNameMaxLength } from '@lobechat/const/plugin';
import { ModelProvider } from 'model-bank';

import { loadModels } from '@/business/client/model-bank/loadModels';
import { composioEnv } from '@/config/composio';
import { isDesktop } from '@/const/version';
import { agentIdentityEnv } from '@/envs/agentIdentity';
import { appEnv, getAppConfig } from '@/envs/app';
import { authEnv } from '@/envs/auth';
import { fileEnv } from '@/envs/file';
import { gatewayEnv } from '@/envs/gateway';
import { goApiEnv } from '@/envs/goApi';
import { imageEnv } from '@/envs/image';
import { knowledgeEnv } from '@/envs/knowledge';
import { langfuseEnv } from '@/envs/langfuse';
import { toolsEnv } from '@/envs/tools';
import { parseSSOProviders } from '@/libs/better-auth/utils/server';
import { oidcIssuerUrl } from '@/libs/oidc-provider/issuer';
import { isTrustedClientEnabled } from '@/libs/trusted-client';
import { parseSystemAgent } from '@/server/globalConfig/parseSystemAgent';
import { isLlmRelayDeploymentReady } from '@/server/modules/AgentRuntime/llmRelay/deployment';
import { goServesDevices } from '@/server/modules/GoAgentRuntime/configuration';
import {
  isLegacyPageCollabEnabled,
  isWorkspacePageCollabEnabled,
} from '@/server/services/pageCollab/config';
import { getSandboxDeployment } from '@/server/services/sandbox/deployment';
import { type GlobalServerConfig } from '@/types/serverConfig';
import { cleanObject } from '@/utils/object';

import {
  genServerAiProvidersConfig,
  type ProviderSpecificConfig,
} from './genServerAiProviderConfig';
import { parseAgentConfig } from './parseDefaultAgent';
import { parseFilesConfig } from './parseFilesConfig';
import { getPublicMemoryExtractionConfig } from './parseMemoryExtractionConfig';
import { getServerFetchOnClientOverride } from './serverFetchOnClient';

/**
 * Get Better-Auth SSO providers list
 * Parses AUTH_SSO_PROVIDERS and returns enabled providers
 */
const getBetterAuthSSOProviders = () => {
  return parseSSOProviders(authEnv.AUTH_SSO_PROVIDERS);
};

/**
 * Which Agent Gateway wire protocol the client may dial.
 *
 * The multiplexed `/v2/ws` socket only exists on the gateway that ships with
 * business builds. A self-hosted deployment runs `lobehub/lobehub-gateway`,
 * which serves `GET /ws` and nothing else — a client that picks v2 there only
 * reaches a working socket after burning its dial budget on 404s, so the
 * default has to be the one that works everywhere. `AGENT_GATEWAY_PROTOCOL`
 * overrides both guesses, which is what an on-prem business deployment sitting
 * in front of a v1 gateway needs.
 */
const resolveAgentGatewayProtocol = (): 1 | 2 => {
  if (appEnv.AGENT_GATEWAY_PROTOCOL === 2) return 2;
  if (appEnv.AGENT_GATEWAY_PROTOCOL === 1) return 1;

  return ENABLE_BUSINESS_FEATURES ? 2 : 1;
};

/**
 * The client compares origins, so a base URL with a path is not exposed: an origin
 * alone would make it build and match links the host does not serve.
 */
const getFileLinkOrigin = () => {
  const fileLinkBase = appEnv.EDGE_URL || appEnv.LOBEHUB_URL;
  if (!fileLinkBase) return undefined;

  const { origin, pathname } = new URL(fileLinkBase);
  return pathname === '/' ? { fileLinkOrigin: origin } : undefined;
};

const getAiProviderSpecificConfig = () => {
  const aiProviderSpecificConfig: Record<string, ProviderSpecificConfig> = {
    azure: {
      enabledKey: 'ENABLED_AZURE_OPENAI',
      withDeploymentName: true,
    },
    azureai: {
      withDeploymentName: true,
    },
    bedrock: {
      enabledKey: 'ENABLED_AWS_BEDROCK',
      modelListKey: 'AWS_BEDROCK_MODEL_LIST',
    },
    deepseek: {
      enabledKey: 'ENABLED_DEEPSEEK',
    },
    giteeai: {
      enabledKey: 'ENABLED_GITEE_AI',
      modelListKey: 'GITEE_AI_MODEL_LIST',
    },
    kimicodingplan: {
      withDeploymentName: true,
    },
    lmstudio: {
      fetchOnClient: getServerFetchOnClientOverride('lmstudio'),
    },
    magpie: {
      fetchOnClient: getServerFetchOnClientOverride('magpie'),
    },
    ollama: {
      enabled: isDesktop ? true : undefined,
      fetchOnClient: getServerFetchOnClientOverride('ollama'),
    },
    ollamacloud: {
      enabledKey: 'ENABLED_OLLAMA_CLOUD',
    },
    qwen: {
      withDeploymentName: true,
    },
    spark: {
      withDeploymentName: true,
    },
    tencentcloud: {
      enabledKey: 'ENABLED_TENCENT_CLOUD',
      modelListKey: 'TENCENT_CLOUD_MODEL_LIST',
    },
    unsloth: {
      fetchOnClient: getServerFetchOnClientOverride('unsloth'),
    },
    volcengine: {
      withDeploymentName: true,
    },
    volcenginecodingplan: {
      withDeploymentName: true,
    },
  };

  // In business feature mode, keep the built-in provider as the only default-enabled
  // provider while preserving provider-specific metadata such as fetch/model-list keys.
  // Non-business builds keep the upstream defaults.
  if (ENABLE_BUSINESS_FEATURES) {
    for (const provider of Object.values(ModelProvider)) {
      aiProviderSpecificConfig[provider] = {
        ...aiProviderSpecificConfig[provider],
        enabled: provider === ModelProvider.LobeHub,
      };
    }
  }

  return aiProviderSpecificConfig;
};

/** Resolve one provider without rebuilding the global config or reloading its catalog. */
export const getServerAiProviderConfig = async (provider: ModelProvider) => {
  const models = await loadModels();
  const configs = await genServerAiProvidersConfig(
    getAiProviderSpecificConfig(),
    [provider],
    models,
  );
  const config = configs[provider];

  return {
    ...config,
    serverModelLists:
      config.serverModelLists ?? models.filter((model) => model.providerId === provider),
  };
};

const knownModelProviders = new Set<string>(Object.values(ModelProvider));

/**
 * Env-parsed models for one provider (`*_MODEL_LIST`), or that provider's
 * bundled cards when the variable is unset. Ids outside {@link ModelProvider}
 * have no server list.
 */
export const readProviderServerModelList = async (provider: string) => {
  if (!knownModelProviders.has(provider)) return undefined;
  return (await getServerAiProviderConfig(provider as ModelProvider)).serverModelLists;
};

/**
 * The model an unset file embedding slot runs, for Service Model to show. An
 * invalid `DEFAULT_FILES_CONFIG` still fails where embedding runs, as before;
 * it must not take the whole client config down with it.
 */
const getDeploymentFileEmbeddingModel = () => {
  try {
    return parseFilesConfig(knowledgeEnv.DEFAULT_FILES_CONFIG).embeddingModel;
  } catch {
    return undefined;
  }
};

export const getServerGlobalConfig = async () => {
  const { DEFAULT_AGENT_CONFIG } = getAppConfig();

  const enableGatewayMode =
    ENABLE_BUSINESS_FEATURES || (!!appEnv.ENABLE_AGENT_GATEWAY && !!appEnv.AGENT_GATEWAY_URL);

  const goDeviceGateway = goServesDevices();

  const config: GlobalServerConfig = {
    agentIdentityProviders:
      // A key alone cannot receive: the account secret is minted when
      // provisioning registers a webhook, so without either a public webhook
      // endpoint or a shared signing secret every inbound delivery is rejected
      // as unsigned and a fresh mailbox would look active but never fill.
      // Addresses that already exist stay reachable through the identity tab.
      agentIdentityEnv.ENABLED_AGENT_MAIL &&
      !!(agentIdentityEnv.AGENT_MAIL_WEBHOOK_URL || agentIdentityEnv.AGENT_MAIL_WEBHOOK_SECRET)
        ? ['agent-mail']
        : [],
    aiProvider: await genServerAiProvidersConfig(getAiProviderSpecificConfig()),
    defaultAgent: {
      config: parseAgentConfig(DEFAULT_AGENT_CONFIG),
    },
    deviceGatewayConfigured: !!gatewayEnv.DEVICE_GATEWAY_URL,
    // Never fall back to the server-internal DEVICE_GATEWAY_URL.
    ...(gatewayEnv.DEVICE_GATEWAY_PUBLIC_URL
      ? { deviceGatewayUrl: gatewayEnv.DEVICE_GATEWAY_PUBLIC_URL }
      : undefined),
    // Clients log in to the Go gateway in another way.
    ...(goDeviceGateway && { deviceGatewayEngine: 'go-v1', deviceGatewayUrl: goDeviceGateway }),
    disableEmailPassword: authEnv.AUTH_DISABLE_EMAIL_PASSWORD,
    enableBusinessFeatures: ENABLE_BUSINESS_FEATURES,
    enableEmailVerification: authEnv.AUTH_EMAIL_VERIFICATION,
    enableComposio: !!composioEnv.COMPOSIO_API_KEY,
    enableGatewayMode,
    enableGoApi: !!goApiEnv.GO_API_URL,
    enableLobehubSkill: isTrustedClientEnabled(),
    enableMagicLink: authEnv.AUTH_ENABLE_MAGIC_LINK,
    enableMarketTrustedClient: isTrustedClientEnabled(),
    enablePageCollab: enableGatewayMode && isLegacyPageCollabEnabled(),
    enableUploadFileToServer: !!fileEnv.S3_SECRET_ACCESS_KEY,
    enableWorkspacePageCollab: enableGatewayMode && isWorkspacePageCollabEnabled(),
    enableMultimodalUnderstanding: !!(
      toolsEnv.MULTIMODAL_UNDERSTANDING_PROVIDER && toolsEnv.MULTIMODAL_UNDERSTANDING_MODEL
    ),
    ...(toolsEnv.MULTIMODAL_UNDERSTANDING_PROVIDER && toolsEnv.MULTIMODAL_UNDERSTANDING_MODEL
      ? {
          multimodalUnderstanding: {
            model: toolsEnv.MULTIMODAL_UNDERSTANDING_MODEL,
            provider: toolsEnv.MULTIMODAL_UNDERSTANDING_PROVIDER,
          },
        }
      : undefined),

    // Expose Agent Gateway URL to client (used by hetero agents; also required for queue mode)
    ...(appEnv.AGENT_GATEWAY_URL ? { agentGatewayUrl: appEnv.AGENT_GATEWAY_URL } : undefined),
    agentGatewayProtocol: resolveAgentGatewayProtocol(),
    // Whether the server can relay an LLM call to a tab (gateway + Redis): only
    // then does the browser drop its own provider fallback for the one-shot relay.
    llmRelayAvailable: isLlmRelayDeploymentReady(),

    // The host `/f/:id` links are built on (`getFileProxyUrl`), so the client
    // recognizes them as this app's files.
    ...getFileLinkOrigin(),
    image: cleanObject({
      defaultImageNum: imageEnv.AI_IMAGE_DEFAULT_IMAGE_NUM,
    }),
    memory: {
      userMemory: cleanObject(getPublicMemoryExtractionConfig()),
    },
    oAuthSSOProviders: getBetterAuthSSOProviders(),
    // The provider's own issuer (`libs/oidc-provider/issuer.ts`).
    ...(appEnv.APP_URL ? { oidcIssuer: oidcIssuerUrl() } : undefined),
    // Removing OIDC_SERVICE_URL, the way back to the built-in provider, brings the clients back too.
    ...(authEnv.OIDC_SERVICE_URL && authEnv.OIDC_PUBLIC_URL
      ? { oidcPublicUrl: authEnv.OIDC_PUBLIC_URL }
      : undefined),
    sandbox: getSandboxDeployment(),
    systemAgent: {
      ...parseSystemAgent(appEnv.SYSTEM_AGENT),
      fileEmbedding: getDeploymentFileEmbeddingModel(),
    },
    telemetry: {
      langfuse: langfuseEnv.ENABLE_LANGFUSE,
    },
    // The client-driven chat path generates tool names in the browser, so the
    // server-only `TOOL_NAME_MAX_LENGTH` has to travel with the config for `0`
    // (compression off) to have any effect outside gateway mode. Parsed with the
    // resolver's own function so both sides read the raw value identically —
    // unset/invalid stays `undefined`, i.e. the resolver's default 64.
    toolNameMaxLength: parseToolNameMaxLength(toolsEnv.TOOL_NAME_MAX_LENGTH),
  };

  return config;
};

export const getServerDefaultAgentConfig = () => {
  const { DEFAULT_AGENT_CONFIG } = getAppConfig();

  return parseAgentConfig(DEFAULT_AGENT_CONFIG) || {};
};

export const getServerDefaultFilesConfig = () => {
  return parseFilesConfig(knowledgeEnv.DEFAULT_FILES_CONFIG);
};
