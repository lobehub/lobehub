/**
 * `purpose` of the token that lets a browser watch one of its own runs on the
 * agent gateway. It is signed with the same key as access tokens, so every
 * LobeHub server login verifier must reject it.
 */
export const AGENT_GATEWAY_OBSERVE_JWT_PURPOSE = 'agent-gateway-observe';
