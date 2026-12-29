import { appEnv } from '@/envs/app';
import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

/**
 * Whether this deployment can relay an LLM call to a browser tab: it pushes to
 * an Agent Gateway (URL + service token). Redis, which relayed calls run
 * through, is a hard requirement of the app, so it is not checked here.
 * Exposed to the browser (`llmRelayAvailable`) so a tab only gives up its own
 * provider fallback where the server can actually relay.
 */
export const isLlmRelayDeploymentReady = (): boolean =>
  !!(appEnv.AGENT_GATEWAY_INTERNAL_URL || appEnv.AGENT_GATEWAY_URL) &&
  !!appEnv.AGENT_GATEWAY_SERVICE_TOKEN;

/**
 * The same for runs of the Go engine. Their clients have to follow them through
 * that Agent Gateway. One that follows them at the Go gateway hears of nothing
 * that is sent here.
 */
export const isGoLlmRelayReady = ({
  AGENT_RUNTIME_GATEWAY_URL,
}: Pick<GoAgentRuntimeDeployment, 'AGENT_RUNTIME_GATEWAY_URL'>) =>
  isLlmRelayDeploymentReady() &&
  appEnv.AGENT_GATEWAY_URL?.replace(/\/+$/, '') === AGENT_RUNTIME_GATEWAY_URL;
