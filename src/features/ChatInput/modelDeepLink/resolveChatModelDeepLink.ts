import type { BusinessModelListGuard } from '@/business/client/hooks/useBusinessModelListGuard';
import type { EnabledProviderWithModels } from '@/types/aiProvider';

/**
 * Query parameters that open a new conversation on a given model, e.g.
 * `/agent/inbox?model=claude-sonnet-4-5&provider=anthropic`. The website's model
 * pages link here so "Chat with Claude" lands on Claude, not the default model.
 */
export const CHAT_MODEL_QUERY = 'model';
export const CHAT_PROVIDER_QUERY = 'provider';

interface ResolveChatModelDeepLinkParams {
  enabledList: EnabledProviderWithModels[];
  guard?: Pick<
    BusinessModelListGuard,
    'getModelDisabledReason' | 'isModelHidden' | 'isModelRestricted'
  >;
  model?: string | null;
  provider?: string | null;
}

/**
 * The enabled chat model a `?model=` / `?provider=` link names, or `undefined`
 * when the viewer cannot run it (unknown, disabled, hidden or above their plan),
 * so the conversation silently keeps its default model.
 *
 * `provider` is a preference, not a requirement: the website cannot know which
 * provider serves a model for this viewer (a cloud account runs Claude through
 * the hosted provider, a self-hosted one through `anthropic`), so when the named
 * provider does not offer the model, the first enabled provider that does wins.
 */
export const resolveChatModelDeepLink = ({
  enabledList,
  guard,
  model,
  provider,
}: ResolveChatModelDeepLinkParams): { model: string; provider: string } | undefined => {
  const modelId = model?.trim();
  if (!modelId) return;
  const providerId = provider?.trim();

  const usable = (providerGroup: EnabledProviderWithModels) =>
    providerGroup.children.some((item) => item.id === modelId) &&
    !guard?.isModelHidden?.(modelId, providerGroup.id) &&
    !guard?.isModelRestricted?.(modelId, providerGroup.id) &&
    !guard?.getModelDisabledReason?.(modelId, providerGroup.id);

  const match =
    (providerId && enabledList.find((group) => group.id === providerId && usable(group))) ||
    enabledList.find(usable);

  return match ? { model: modelId, provider: match.id } : undefined;
};

interface PlanChatModelDeepLinkParams extends ResolveChatModelDeepLinkParams {
  /** The viewer may switch this agent's model (not pinned by its author, not use-only). */
  canSelectModel: boolean;
  /** The conversation is not a blank one: an existing topic or a sub-agent thread. */
  hasConversation: boolean;
  /** Agent config, model access and the enabled model list have loaded. */
  ready: boolean;
}

/**
 * What a `?model=` / `?provider=` visit does:
 * - `wait`: keep the parameters until everything loads.
 * - `{ target: undefined }`: drop them and keep the default model; an existing
 *   topic keeps its pin, a locked agent its model, and an unusable model falls back.
 * - `{ target }`: drop them and open the blank conversation on `target`.
 */
export const planChatModelDeepLink = ({
  canSelectModel,
  hasConversation,
  ready,
  ...params
}: PlanChatModelDeepLinkParams): 'wait' | { target?: { model: string; provider: string } } => {
  if (!params.model && !params.provider) return { target: undefined };
  if (!ready) return 'wait';
  if (hasConversation || !canSelectModel) return { target: undefined };

  return { target: resolveChatModelDeepLink(params) };
};

/**
 * Whether the page has settled on the agent and topic the URL names. A slug
 * route (`/agent/inbox`) still redirects to the agent id, carrying the query it
 * read before the deep link was consumed; deciding before then would see the
 * params come back and hold `?message=` forever.
 */
export const isChatModelDeepLinkRouteSettled = ({
  agentId,
  contextTopicId,
  routeAgentId,
  routeTopicId,
}: {
  agentId?: string;
  contextTopicId?: string | null;
  routeAgentId?: string;
  routeTopicId?: string;
}) =>
  !!agentId &&
  (!routeAgentId || routeAgentId === agentId) &&
  (!routeTopicId || contextTopicId === routeTopicId);
