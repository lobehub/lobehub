import type { HarnessDefinitionEntry } from '../adapters/definitions';
import { getHarnessDefinition, HARNESS_DEFINITIONS } from '../adapters/definitions';
import type {
  HeterogeneousProviderBindingCapability,
  HeterogeneousProviderBindingError,
  HeterogeneousProviderBindingProtocol,
  HeterogeneousProviderBindingResolution,
  ResolveHeterogeneousProviderBindingInput,
  ResolveHeterogeneousProviderBindingResult,
} from './types';

type ProviderBindingDefinition = Extract<HarnessDefinitionEntry, { providerBinding: object }>;

const isProviderBindingDefinition = (
  definition: HarnessDefinitionEntry,
): definition is ProviderBindingDefinition => 'providerBinding' in definition;

const PROVIDER_BINDING_DEFINITIONS = HARNESS_DEFINITIONS.filter(isProviderBindingDefinition);

export const HETEROGENEOUS_PROVIDER_BINDING_AGENT_TYPES = PROVIDER_BINDING_DEFINITIONS.map(
  ({ type }) => type,
) as ProviderBindingDefinition['type'][];

const CAPABILITIES = new Map<string, HeterogeneousProviderBindingCapability>(
  PROVIDER_BINDING_DEFINITIONS.map(({ providerBinding, type }) => [
    type,
    { agentType: type, protocols: providerBinding.protocols },
  ]),
);

const FIRST_PARTY_PROVIDER: Partial<Record<HeterogeneousProviderBindingProtocol, string>> = {
  'anthropic-messages': 'anthropic',
  'openai-chat-completions': 'openai',
};

/**
 * Endpoints of built-in providers whose settings may leave the base URL empty
 * because the provider's own runtime supplies it. An external CLI never runs
 * that runtime, so it gets the endpoint from here instead.
 */
const DEFAULT_PROVIDER_ENDPOINTS: Partial<
  Record<HeterogeneousProviderBindingProtocol, Record<string, string>>
> = {
  'anthropic-messages': { anthropic: 'https://api.anthropic.com' },
  'google-generative-ai': {
    google: 'https://generativelanguage.googleapis.com/v1beta',
  },
  'openai-chat-completions': {
    lobebase: 'https://api.lobebase.com/v1',
    openai: 'https://api.openai.com/v1',
    orvado: 'https://orvado.dev/v1',
  },
  'openai-responses': {
    lobebase: 'https://api.lobebase.com/v1',
    openai: 'https://api.openai.com/v1',
    orvado: 'https://orvado.dev/v1',
  },
};

const nonEmptyString = (value: unknown): string | undefined => {
  const normalized = typeof value === 'string' ? value.trim() : undefined;
  return normalized || undefined;
};

const stripTrailingSlashes = (value: string): string => {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
};

const normalizeEndpoint = (
  value: unknown,
  protocol: HeterogeneousProviderBindingProtocol,
): string | undefined => {
  const raw = nonEmptyString(value);
  if (!raw) return;

  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return;
    // User info and query/hash values can contain credentials. They are not a
    // supported provider endpoint shape and must never reach profile files or metadata.
    if (url.username || url.password || url.search || url.hash) return;
    const endpoint = stripTrailingSlashes(url.toString());
    // LobeHub's Google runtime accepts a host root and lets the SDK append its
    // default v1beta version. Pi custom providers instead set apiVersion=""
    // and require the configured baseUrl to include the version path.
    if (protocol === 'google-generative-ai' && !/\/v\d+(?:beta\d*)?\/?$/.test(url.pathname)) {
      return `${endpoint}/v1beta`;
    }
    return endpoint;
  } catch {
    return;
  }
};

export const getHeterogeneousProviderBindingCapability = (
  agentType: string | undefined,
): HeterogeneousProviderBindingCapability | undefined =>
  agentType ? CAPABILITIES.get(agentType) : undefined;

export const isHeterogeneousProviderBindingSupported = (agentType: string | undefined): boolean =>
  !!getHeterogeneousProviderBindingCapability(agentType);

export const getProviderInferenceProtocols = (
  providerId: string,
  runtimeConfig: ResolveHeterogeneousProviderBindingInput['runtimeConfig'],
): HeterogeneousProviderBindingProtocol[] => {
  if (!runtimeConfig) return [];

  const sdkType = runtimeConfig.settings.sdkType ?? 'openai';
  if (sdkType === 'anthropic') return ['anthropic-messages'];
  if (sdkType === 'google') return ['google-generative-ai'];
  if (sdkType !== 'openai' && sdkType !== 'router') return [];

  const protocols: HeterogeneousProviderBindingProtocol[] = ['openai-chat-completions'];
  const responsesEnabled =
    runtimeConfig.config?.enableResponseApi ?? (providerId === 'openai' ? true : false);
  const responsesSupported =
    providerId === 'openai' || runtimeConfig.settings.supportResponsesApi === true;
  if (responsesEnabled && responsesSupported) protocols.unshift('openai-responses');
  return protocols;
};

export const resolveProviderBindingProtocol = (
  agentType: string,
  providerId: string,
  runtimeConfig: ResolveHeterogeneousProviderBindingInput['runtimeConfig'],
): HeterogeneousProviderBindingProtocol | undefined => {
  const capability = getHeterogeneousProviderBindingCapability(agentType);
  if (!capability) return;
  const providerProtocols = new Set(getProviderInferenceProtocols(providerId, runtimeConfig));
  return capability.protocols.find((protocol) => providerProtocols.has(protocol));
};

const resolveEndpointError = (
  agentType: string,
  providerId: string,
  rawEndpoint: unknown,
  protocol: HeterogeneousProviderBindingProtocol,
): { endpoint?: string; error?: HeterogeneousProviderBindingError } => {
  const raw = nonEmptyString(rawEndpoint);
  const endpoint = normalizeEndpoint(raw, protocol);
  if (raw && !endpoint) return { error: { code: 'endpointUnsupported', providerId } };
  if (endpoint) return { endpoint };

  const policy = getHarnessDefinition(agentType)?.providerBinding?.endpointPolicy;
  const requiresEndpoint =
    policy === 'required' ||
    protocol === 'openai-responses' ||
    // The CLI only knows the selected wire protocol, not LobeHub's provider id.
    // Without an explicit endpoint, its SDK would silently use OpenAI or
    // Anthropic instead of a third-party provider whose URL LobeHub normally
    // supplies inside that provider's own model runtime.
    (policy === 'first-party-default' && FIRST_PARTY_PROVIDER[protocol] !== providerId);
  if (!requiresEndpoint) return {};

  const defaultEndpoint = DEFAULT_PROVIDER_ENDPOINTS[protocol]?.[providerId];
  if (defaultEndpoint) return { endpoint: defaultEndpoint };

  return { error: { code: 'endpointMissing', providerId } };
};

export const resolveHeterogeneousProviderBinding = ({
  agentType,
  apiConfig,
  checkCredentials = false,
  enabledModels,
  providerEnabled,
  runtimeConfig,
}: ResolveHeterogeneousProviderBindingInput): ResolveHeterogeneousProviderBindingResult => {
  const capability = getHeterogeneousProviderBindingCapability(agentType);
  if (!capability) return { error: { agentType, code: 'agentUnsupported' } };

  if (!apiConfig?.providerId || !apiConfig.model?.trim())
    return { error: { code: 'configMissing' } };

  if (!providerEnabled || !runtimeConfig) {
    return { error: { code: 'providerUnavailable', providerId: apiConfig.providerId } };
  }

  const protocol = resolveProviderBindingProtocol(agentType, apiConfig.providerId, runtimeConfig);
  if (!protocol) {
    return {
      error: { agentType, code: 'protocolMismatch', providerId: apiConfig.providerId },
    };
  }

  if (runtimeConfig.settings.authType && runtimeConfig.settings.authType !== 'apiKey') {
    return { error: { code: 'credentialUnsupported', providerId: apiConfig.providerId } };
  }

  if (checkCredentials && !nonEmptyString(runtimeConfig.keyVaults?.apiKey)) {
    return { error: { code: 'credentialsMissing', providerId: apiConfig.providerId } };
  }

  const endpointResult = resolveEndpointError(
    agentType,
    apiConfig.providerId,
    runtimeConfig.keyVaults?.baseURL,
    protocol,
  );
  if (endpointResult.error) return { error: endpointResult.error };

  let modelMetadata: HeterogeneousProviderBindingResolution['modelMetadata'];
  if (enabledModels) {
    const boundModels = [apiConfig.model, apiConfig.smallFastModel].filter(
      (model): model is string => !!model,
    );
    const unavailableModel = boundModels.find(
      (boundModel) =>
        !enabledModels.some(
          (model) =>
            model.providerId === apiConfig.providerId &&
            model.id === boundModel &&
            model.type === 'chat',
        ),
    );
    if (unavailableModel) {
      return {
        error: {
          code: 'modelUnavailable',
          model: unavailableModel,
          providerId: apiConfig.providerId,
        },
      };
    }
    modelMetadata = enabledModels.find(
      (model) =>
        model.providerId === apiConfig.providerId &&
        model.id === apiConfig.model &&
        model.type === 'chat',
    );
  }

  return {
    resolution: {
      agentType: capability.agentType,
      apiConfig: { ...apiConfig, model: apiConfig.model.trim() },
      endpoint: endpointResult.endpoint,
      modelMetadata,
      protocol,
      providerId: apiConfig.providerId,
      runtimeConfig,
    },
  };
};

export const formatHeterogeneousProviderBindingError = (
  error: HeterogeneousProviderBindingError,
): string => {
  switch (error.code) {
    case 'agentUnsupported': {
      return `${error.agentType} does not support LobeHub Provider binding.`;
    }
    case 'configMissing': {
      return 'A provider and model binding is required.';
    }
    case 'credentialUnsupported': {
      return `Provider "${error.providerId}" uses an authentication scheme this agent does not support.`;
    }
    case 'credentialsMissing': {
      return `Provider "${error.providerId}" has no API key configured.`;
    }
    case 'endpointMissing': {
      return `Provider "${error.providerId}" requires a base URL for this agent.`;
    }
    case 'endpointUnsupported': {
      return `Provider "${error.providerId}" has an unsupported base URL.`;
    }
    case 'modelUnavailable': {
      return `Model "${error.providerId}/${error.model}" is disabled or unavailable.`;
    }
    case 'protocolMismatch': {
      return `Provider "${error.providerId}" does not expose a protocol supported by ${error.agentType}.`;
    }
    case 'providerUnavailable': {
      return `Provider "${error.providerId}" is disabled or unavailable.`;
    }
  }
};
