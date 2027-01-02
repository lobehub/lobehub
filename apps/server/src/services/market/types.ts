import type { LobeToolManifest } from '@lobechat/context-engine';

export interface LobehubSkillExecuteParams {
  args: Record<string, any>;
  context?: { isShareVisitor?: boolean; topicId?: string };
  /** The tools the call was made from, which say whether it had accounts to choose from. */
  manifest?: Pick<LobeToolManifest, 'accountParam'>;
  provider: string;
  timeoutMs?: number;
  toolName: string;
}

export interface LobehubSkillExecuteResult {
  content: string;
  error?: { code: string; message?: string };
  success: boolean;
}

/** A query or header parameter forwarded through the Market OAuth proxy. */
export interface MarketOAuthProxyParameter {
  /** Where the provider request should receive the parameter. */
  in: 'header' | 'query';
  /** Provider request parameter name. */
  name: string;
  /** Provider request parameter value. */
  value: number | string;
}

/** Input for one authenticated provider request through Market. */
export interface MarketOAuthProxyRequest {
  /** Optional JSON body forwarded to the provider. */
  body?: unknown;
  /** Relative provider API path. */
  endpoint: string;
  /** HTTP method used for the provider request. */
  method: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT';
  /** Optional query and header parameters forwarded to the provider. */
  parameters?: MarketOAuthProxyParameter[];
  /** Market OAuth provider identifier. */
  provider: string;
  signal?: AbortSignal;
}

/** Provider response returned through the Market OAuth proxy. */
export interface MarketOAuthProxyResponse {
  /** Parsed provider response body. */
  data: unknown;
  /** Provider-compatible HTTP status returned by Market. */
  status: number;
}
