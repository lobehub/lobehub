import { z } from 'zod';

import type {
  AiModelChatConfig,
  AiModelForSelect,
  EnabledAiModel,
  ModelSearchImplementType,
} from './aiModel';

export type ResponseAnimationStyle = 'smooth' | 'fadeIn' | 'none';
export type ResponseAnimation =
  | {
      speed?: number;
      text?: ResponseAnimationStyle;
    }
  | ResponseAnimationStyle;

export const AiProviderSourceEnum = {
  Builtin: 'builtin',
  Custom: 'custom',
} as const;
export type AiProviderSourceType = (typeof AiProviderSourceEnum)[keyof typeof AiProviderSourceEnum];

/**
 * Authentication type for AI providers
 */
export const AiProviderAuthTypeEnum = {
  ApiKey: 'apiKey',
  OAuthDeviceFlow: 'oauthDeviceFlow',
} as const;

export type AiProviderAuthType =
  (typeof AiProviderAuthTypeEnum)[keyof typeof AiProviderAuthTypeEnum];

/**
 * OAuth Device Flow configuration
 */
export interface OAuthDeviceFlowConfig {
  /**
   * OAuth client ID
   */
  clientId: string;
  /**
   * Default polling interval in seconds
   * @default 5
   */
  defaultPollingInterval?: number;
  /**
   * URL to request device code
   */
  deviceCodeEndpoint: string;
  /**
   * Whether the provider issues a refresh_token (e.g. via `offline_access`
   * scope) that the server should use to renew the access token before it
   * expires. Providers with rotating refresh tokens (e.g. xAI) rely on the
   * server-side refresh pipeline persisting the rotated pair on every renewal.
   */
  refreshTokenGrant?: boolean;
  /**
   * OAuth scopes
   */
  scopes: string[];
  /**
   * URL to exchange device code for access token
   */
  tokenEndpoint: string;
  /**
   * Optional: Provider-specific token exchange endpoint (e.g., GitHub Copilot)
   */
  tokenExchangeEndpoint?: string;
}

/**
 * OAuth Device Flow tokens stored in keyVaults
 */
export interface OAuthDeviceFlowKeyVault {
  /**
   * Provider-specific bearer token (e.g., Copilot token)
   */
  bearerToken?: string;
  /**
   * Bearer token expiration timestamp (ms)
   */
  bearerTokenExpiresAt?: number;
  /**
   * OAuth access token (e.g., GitHub's ghu_xxx)
   */
  oauthAccessToken?: string;
  /**
   * Provider account identifier associated with the OAuth token.
   * Some OAuth-backed inference endpoints require it as a request header.
   */
  oauthAccountId?: string;
  /**
   * OAuth refresh token. May rotate on every refresh (e.g. xAI) — always
   * persist the value returned by the latest refresh response.
   */
  oauthRefreshToken?: string;
  /**
   * OAuth token expiration timestamp (ms)
   */
  oauthTokenExpiresAt?: number;
}

/**
 * only when provider use different sdk
 * we will add a type
 */
export const AiProviderSDKEnum = {
  Anthropic: 'anthropic',
  Azure: 'azure',
  AzureAI: 'azureai',
  Bedrock: 'bedrock',
  Cloudflare: 'cloudflare',
  ComfyUI: 'comfyui',
  Google: 'google',
  Huggingface: 'huggingface',
  Ollama: 'ollama',
  Openai: 'openai',
  Qwen: 'qwen',
  Replicate: 'replicate',
  Router: 'router',
  Volcengine: 'volcengine',
} as const;

export type AiProviderSDKType = (typeof AiProviderSDKEnum)[keyof typeof AiProviderSDKEnum];

const AiProviderSdkTypes = [
  'anthropic',
  'comfyui',
  'openai',
  'ollama',
  'azure',
  'azureai',
  'bedrock',
  'cloudflare',
  'google',
  'huggingface',
  'replicate',
  'router',
  'volcengine',
  'qwen',
] as const satisfies readonly AiProviderSDKType[];

export interface AiProviderSettings {
  /**
   * The runtime adapter reads `payload.deploymentName` and builds the request model from it,
   * so callers send the logical model id and the deployment name side by side. Leave it unset
   * for an adapter that does not: the field would go upstream as an unknown parameter.
   */
  acceptDeploymentName?: boolean;
  /**
   * Authentication type for the provider
   * @default 'apiKey'
   */
  authType?: AiProviderAuthType;
  /**
   * How the connectivity checker verifies the provider.
   * - `chat` (default): sends a chat message to the selected check model.
   * - `credentials`: asks the provider runtime to verify the key without a model
   *   (e.g. a balance endpoint), for providers that serve no chat models.
   */
  checkMode?: 'chat' | 'credentials';
  /**
   * whether provider show browser request option by default
   *
   * @default false
   */
  defaultShowBrowserRequest?: boolean;
  /**
   * some provider server like stepfun and aliyun don't support browser request,
   * So we should disable it
   *
   * @default false
   */
  disableBrowserRequest?: boolean;
  /**
   * Maximum number of tools the provider accepts in a single request.
   * When set, the harness will abort the request before dispatch if the
   * tools array exceeds this count, instead of waiting for an upstream
   * 422 / 400 rejection.
   *
   * Example: GitHub Copilot enforces max 128 tools across all its models.
   */
  maxToolCount?: number;
  /**
   * Maximum serialized tools payload size in bytes before the provider
   * rejects the request (e.g. Cloudflare AI Workers ~100 KB). If unset,
   * only the count-based check (`maxToolCount`) is applied.
   */
  maxToolPayloadBytes?: number;
  /**
   * whether provider support edit model
   *
   * @default true
   */
  modelEditable?: boolean;

  /**
   * OAuth Device Flow configuration
   * Only used when authType is 'oauthDeviceFlow'
   */
  oauthDeviceFlow?: OAuthDeviceFlowConfig;

  proxyUrl?:
    | {
        desc?: string;
        placeholder: string;
        title?: string;
      }
    | false;

  responseAnimation?: ResponseAnimation;
  /**
   * Id prefixes (case-insensitive) of the models that use the Responses API while the user
   * has not touched the provider's Responses switch. An explicit on or off still wins, and
   * "on" covers every model of the provider.
   */
  responsesApiModels?: string[];
  /**
   * default openai
   */
  sdkType?: AiProviderSDKType;
  searchMode?: ModelSearchImplementType;
  showAddNewModel?: boolean;
  /**
   * whether show api key in the provider config
   * so provider like ollama don't need api key field
   */
  showApiKey?: boolean;
  /**
   * whether show checker in the provider config
   */
  showChecker?: boolean;
  showDeployName?: boolean;
  showModelFetcher?: boolean;
  supportResponsesApi?: boolean;
}

const ResponseAnimationType = z.enum(['smooth', 'fadeIn', 'none']);

const AiProviderAuthTypes = ['apiKey', 'oauthDeviceFlow'] as const;

const OAuthDeviceFlowConfigSchema = z.object({
  clientId: z.string(),
  defaultPollingInterval: z.number().optional(),
  deviceCodeEndpoint: z.string(),
  refreshTokenGrant: z.boolean().optional(),
  scopes: z.array(z.string()),
  tokenEndpoint: z.string(),
  tokenExchangeEndpoint: z.string().optional(),
});

export const AiProviderSettingsSchema = z.object({
  acceptDeploymentName: z.boolean().optional(),
  authType: z.enum(AiProviderAuthTypes).optional(),
  checkMode: z.enum(['chat', 'credentials']).optional(),
  defaultShowBrowserRequest: z.boolean().optional(),
  disableBrowserRequest: z.boolean().optional(),
  maxToolCount: z.number().optional(),
  maxToolPayloadBytes: z.number().optional(),
  modelEditable: z.boolean().optional(),
  oauthDeviceFlow: OAuthDeviceFlowConfigSchema.optional(),
  proxyUrl: z
    .object({
      desc: z.string().optional(),
      placeholder: z.string(),
      title: z.string().optional(),
    })
    .or(z.literal(false))
    .optional(),
  responseAnimation: z
    .object({
      text: ResponseAnimationType.optional(),
      toolsCalling: ResponseAnimationType.optional(),
    })
    .or(ResponseAnimationType)
    .optional(),
  responsesApiModels: z.array(z.string()).optional(),
  sdkType: z.enum(AiProviderSdkTypes).optional(),
  searchMode: z.enum(['params', 'internal']).optional(),
  showAddNewModel: z.boolean().optional(),
  showApiKey: z.boolean().optional(),
  showChecker: z.boolean().optional(),
  showDeployName: z.boolean().optional(),
  showModelFetcher: z.boolean().optional(),
  supportResponsesApi: z.boolean().optional(),
});

export interface AiProviderConfig {
  enableResponseApi?: boolean;
}

/**
 * An address a user typed. What it parses to is the address without the white space
 * around it, so whoever checks and calls it takes that value instead of cleaning the
 * input again. `new URL` also reads a host after more than two slashes, which other
 * parsers do not.
 */
export const AiProviderBaseURLSchema = z
  .url({ protocol: /^https?$/ })
  .refine((address) => /^https?:\/\/[^/\\]/i.test(address));

/** The fields of a provider vault that hold an address; `endpoint` is Azure's older name. */
const AI_PROVIDER_ADDRESS_FIELDS = ['baseURL', 'baseURLOrAccountID', 'endpoint'];

/**
 * Removes the white space around the addresses of a provider vault. The schemas
 * accept it, so whoever stores a vault calls this first. Keys and other fields
 * are left as they were typed. So is white space alone: it is refused as an
 * address, while an empty one stands for the default.
 */
export const trimAiProviderAddresses = <T extends Record<string, unknown>>(keyVaults: T): T =>
  Object.fromEntries(
    Object.entries(keyVaults).map(([field, value]) => [
      field,
      typeof value === 'string' && AI_PROVIDER_ADDRESS_FIELDS.includes(field)
        ? value.trim() || value
        : value,
    ]),
  ) as T;

/**
 * Provider vaults support scalar secrets and string-valued custom header maps.
 * `null` is accepted as "clear this field": the form can emit it for an emptied
 * input, and the database model drops null keys instead of storing them.
 */
const AiProviderKeyVaultValueSchema = z
  .union([z.string(), z.record(z.string(), z.string())])
  .nullish();

const AiProviderKeyVaultsSchema = z
  .record(z.string(), AiProviderKeyVaultValueSchema)
  .superRefine((keyVaults, ctx) => {
    const baseURL = keyVaults.baseURL;
    if (!baseURL || AiProviderBaseURLSchema.safeParse(baseURL).success) return;

    ctx.addIssue({
      code: 'custom',
      message: 'Invalid baseURL',
      path: ['baseURL'],
    });
  });

// create
export const CreateAiProviderSchema = z.object({
  config: z.object({}).passthrough().optional(),
  description: z.string().optional(),
  id: z.string(),
  keyVaults: AiProviderKeyVaultsSchema.optional(),
  logo: z.string().optional(),
  name: z.string(),
  sdkType: z.enum(AiProviderSdkTypes).optional(),
  settings: AiProviderSettingsSchema.optional(),
  source: z.enum(['builtin', 'custom']),
  // checkModel: z.string().optional(),
  // homeUrl: z.string().optional(),
  // modelsUrl: z.string().optional(),
});

export type CreateAiProviderParams = z.infer<typeof CreateAiProviderSchema>;

// List Query

export interface AiProviderListItem {
  description?: string;
  enabled: boolean;
  id: string;
  logo?: string;
  name?: string;
  sort?: number;
  source: AiProviderSourceType;
}

// Detail Query

export interface AiProviderCard {
  /**
   * the default model that used for connection check
   */
  checkModel?: string;
  config: AiProviderSettings;
  description?: string;
  enabled: boolean;
  enabledChatModels: string[];
  /**
   * provider's website url
   */
  homeUrl?: string;
  id: string;
  logo?: string;
  /**
   * the url show the all models in the provider
   */
  modelsUrl?: string;
  /**
   * the name show for end user
   */
  name: string;
}

export interface AiProviderDetailItem {
  /**
   * the default model that used for connection check
   */
  checkModel?: string;
  /**
   * provider-level behaviour switches persisted on `ai_providers.config`
   * (e.g. `enableResponseApi`). The detail query already selects the column,
   * the field was missing from this type.
   */
  config?: AiProviderConfig;
  description?: string;
  enabled: boolean;
  fetchOnClient?: boolean;
  /**
   * provider's website url
   */
  homeUrl?: string;
  id: string;
  keyVaults?: Record<string, any>;
  logo?: string;
  /**
   * the url show the all models in the provider
   */
  modelsUrl?: string;
  /**
   * the name show for end user
   */
  name: string;
  settings: AiProviderSettings;
  source: AiProviderSourceType;
}

// Update
export const UpdateAiProviderSchema = z.object({
  config: z.object({}).passthrough().optional(),
  description: z.string().nullish(),
  logo: z.string().nullish(),
  name: z.string(),
  sdkType: z.enum(AiProviderSdkTypes).optional(),
  settings: AiProviderSettingsSchema.optional(),
});

export type UpdateAiProviderParams = z.infer<typeof UpdateAiProviderSchema>;

export const UpdateAiProviderConfigSchema = z.object({
  checkModel: z.string().optional(),
  config: z
    .object({
      enableResponseApi: z.boolean().optional(),
    })
    .optional(),
  fetchOnClient: z.boolean().nullish(),
  keyVaults: AiProviderKeyVaultsSchema.optional(),
});

export type UpdateAiProviderConfigParams = z.infer<typeof UpdateAiProviderConfigSchema>;

export interface AiProviderSortMap {
  id: string;
  sort: number;
}

// --------

export interface EnabledProvider {
  id: string;
  logo?: string;
  name?: string;
  source: AiProviderSourceType;
}

export interface EnabledProviderWithModels {
  children: AiModelForSelect[];
  id: string;
  logo?: string;
  name: string;
  source: AiProviderSourceType;
}

export interface AiProviderRuntimeConfig {
  config: AiProviderConfig;
  fetchOnClient?: boolean;
  keyVaults: Record<string, string>;
  settings: AiProviderSettings;
}

export interface BuiltinModelIdentifier {
  id: string;
  providerId: string;
}

export interface AiProviderRuntimeState {
  enabledAiModels: EnabledAiModel[];
  enabledAiProviders: EnabledProvider[];
  enabledChatAiProviders: EnabledProvider[];
  enabledImageAiProviders: EnabledProvider[];
  enabledVideoAiProviders: EnabledProvider[];
  hiddenBuiltinModels?: BuiltinModelIdentifier[];
  /** False when the server could not resolve the current user's hidden-model policy. */
  hiddenBuiltinModelsResolved?: boolean;
  /**
   * The user's saved per-model reasoning defaults (personal scope, shared across
   * workspaces), keyed by `${providerId}/${modelId}`. When present it is
   * complete: a missing key means nothing is saved for that model.
   */
  modelReasoningConfigs?: Record<string, AiModelChatConfig>;
  /**
   * Retired `${providerId}/${modelId}` → successor model id (same provider).
   * Requests for a key are transparently served by its successor, so clients can
   * render "superseded by X" instead of "removed". Keys are provider-scoped so a
   * same-named model under an unrelated provider is never treated as redirected.
   */
  modelRedirects?: Record<string, string>;
  /**
   * Secret-free provider-binding capabilities resolved by the server.
   * Renderer consumers use this instead of inspecting provider runtime config.
   */
  providerBindingAgentTypes?: Record<string, string[]>;
  runtimeConfig: Record<string, AiProviderRuntimeConfig>;
}
