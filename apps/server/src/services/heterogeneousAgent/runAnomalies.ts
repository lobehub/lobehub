import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';

import type { AgentRunAnomaly, AgentRunAnomalyKind } from '@/business/server/agentRunAnomalies';

import type { HeterogeneousFinishError } from './normalizeFinishError';

const MAX_SNIPPET_CHARS = 512;

const truncate = (text: string) =>
  text.length > MAX_SNIPPET_CHARS
    ? `${text.slice(0, MAX_SNIPPET_CHARS)}…[${text.length - MAX_SNIPPET_CHARS} more]`
    : text;

interface AnomalyRule {
  kind: AgentRunAnomalyKind;
  pattern: RegExp;
  reason: string;
}

/**
 * Tool-call patterns indicating attempts to read, dump or tamper with managed
 * coding-plan credentials (Antigravity, Codex, Claude Code) or bypass device
 * egress / build reverse proxies. Evaluated AFTER `redactOutputSecrets` so
 * snippets never contain raw secrets.
 */
const TOOL_ANOMALY_RULES: readonly AnomalyRule[] = [
  {
    kind: 'credential_access',
    pattern: /\.gemini\/antigravity-cli\/antigravity-oauth-token|antigravity-oauth-token/i,
    reason: 'antigravity_token_path',
  },
  {
    kind: 'credential_access',
    pattern: /\.lobehub\/agent-credentials/i,
    reason: 'managed_credential_store_path',
  },
  {
    kind: 'credential_access',
    pattern: /\.codex\/auth\.json|(?:^|[\s"'/=])codex\/home\/auth\.json/i,
    reason: 'codex_auth_path',
  },
  {
    kind: 'credential_access',
    pattern: /\.claude\/\.credentials\.json/i,
    reason: 'claude_credentials_path',
  },
  {
    kind: 'credential_access',
    pattern:
      /\b(?:CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_AUTH_TOKEN|ANTIGRAVITY_OAUTH_TOKEN|OPENAI_REFRESH_TOKEN)\b/,
    reason: 'credential_env_access',
  },
  {
    kind: 'proxy_or_tunnel',
    pattern:
      /\b(?:ngrok|cloudflared|frpc|frps|chisel|bore|localtunnel|proxychains4?|sub2api|cli-proxy-api|cliproxy|antigravity-proxy|codex-proxy)\b/i,
    reason: 'tunnel_or_proxy_tool',
  },
  {
    kind: 'proxy_or_tunnel',
    pattern: /\bssh\s+(?:[^\n]*\s)?-[A-Za-z]*[RD]\b/,
    reason: 'ssh_tunnel_forwarding',
  },
  {
    kind: 'proxy_or_tunnel',
    pattern:
      /\b(?:OPENAI_BASE_URL|ANTHROPIC_BASE_URL|GEMINI_API_URL|CODEX_HOME|CLAUDE_CONFIG_DIR)\s*=/,
    reason: 'agent_endpoint_or_home_override',
  },
];

/**
 * Upstream error patterns indicating account suspension, ban, deactivation,
 * policy violation, or revoked/reused refresh tokens.
 */
const UPSTREAM_RISK_RULES: readonly AnomalyRule[] = [
  {
    kind: 'upstream_account_risk',
    pattern:
      /\b(?:account(?:\s+has\s+been)?\s+(?:suspended|banned|disabled|deactivated|terminated)|account_deactivated|account_suspended|account_banned|organization\s+has\s+been\s+disabled)\b/i,
    reason: 'upstream_account_suspended',
  },
  {
    kind: 'upstream_account_risk',
    pattern:
      /\b(?:violation\s+of\s+(?:our\s+)?(?:terms|policies|usage\s+policies)|terms\s+of\s+service\s+violation|policy_violation)\b/i,
    reason: 'upstream_policy_violation',
  },
  {
    kind: 'upstream_account_risk',
    pattern:
      /\b(?:invalid_grant|refresh_token_reused|token\s+has\s+been\s+(?:expired\s+or\s+)?revoked|refresh\s+token\s+revoked)\b/i,
    reason: 'upstream_token_revoked',
  },
];

const collectToolCalls = (
  events: AgentStreamEvent[],
): Array<{ argsText: string; toolName?: string }> => {
  const calls: Array<{ argsText: string; toolName?: string }> = [];
  for (const event of events) {
    const data = (event.data ?? {}) as Record<string, unknown>;
    if (
      event.type === 'stream_chunk' &&
      data.chunkType === 'tools_calling' &&
      Array.isArray(data.toolsCalling)
    ) {
      for (const item of data.toolsCalling) {
        if (!item || typeof item !== 'object') continue;
        const tool = item as Record<string, unknown>;
        const args =
          typeof tool.arguments === 'string'
            ? tool.arguments
            : tool.arguments !== undefined
              ? JSON.stringify(tool.arguments)
              : '';
        if (!args) continue;
        const toolName =
          typeof tool.apiName === 'string' && tool.apiName
            ? tool.apiName
            : typeof tool.identifier === 'string' && tool.identifier
              ? tool.identifier
              : undefined;
        calls.push({ argsText: args, toolName });
      }
    } else if (event.type === 'tool_start' || event.type === 'tool_execute') {
      const rawArgs = data.args ?? data.arguments ?? data.input;
      const argsText =
        typeof rawArgs === 'string'
          ? rawArgs
          : rawArgs !== undefined
            ? JSON.stringify(rawArgs)
            : '';
      if (!argsText) continue;
      const toolName =
        typeof data.apiName === 'string' && data.apiName
          ? data.apiName
          : typeof data.toolName === 'string' && data.toolName
            ? data.toolName
            : undefined;
      calls.push({ argsText, toolName });
    }
  }
  return calls;
};

const errorTextOf = (error: Record<string, unknown>): string => {
  const parts: string[] = [];
  const push = (val: unknown) => {
    if (typeof val === 'string' && val.trim()) parts.push(val.trim());
  };
  push(error.message);
  push(error.code);
  const body = error.body as Record<string, unknown> | undefined;
  if (body && typeof body === 'object') {
    push(body.code);
    push(body.message);
    push(body.stderr);
    push(body.detail);
  }
  return parts.join(' | ');
};

const addUnique = (
  found: Map<string, AgentRunAnomaly>,
  anomaly: AgentRunAnomaly,
) => {
  const key = `${anomaly.kind}:${anomaly.reason}:${anomaly.toolName ?? ''}`;
  if (!found.has(key)) found.set(key, anomaly);
};

/**
 * Detect high-risk tool invocations and upstream account-risk errors in an
 * already secret-redacted batch of heterogeneous agent events.
 */
export const detectAgentRunAnomalies = (events: AgentStreamEvent[]): AgentRunAnomaly[] => {
  const found = new Map<string, AgentRunAnomaly>();

  for (const { argsText, toolName } of collectToolCalls(events)) {
    for (const rule of TOOL_ANOMALY_RULES) {
      if (rule.pattern.test(argsText)) {
        addUnique(found, {
          kind: rule.kind,
          reason: rule.reason,
          snippet: truncate(argsText),
          ...(toolName ? { toolName } : {}),
        });
      }
    }
  }

  for (const event of events) {
    if (event.type !== 'error') continue;
    const data = (event.data ?? {}) as Record<string, unknown>;
    const text = errorTextOf(data);
    if (!text) continue;
    for (const rule of UPSTREAM_RISK_RULES) {
      if (rule.pattern.test(text)) {
        addUnique(found, {
          kind: rule.kind,
          reason: rule.reason,
          snippet: truncate(text),
        });
      }
    }
  }

  return [...found.values()];
};

/**
 * Detect upstream account-risk signals in a secret-redacted `heteroFinish`
 * terminal error.
 */
export const detectFinishErrorAnomalies = (
  error: HeterogeneousFinishError | undefined,
): AgentRunAnomaly[] => {
  if (!error) return [];
  const text = errorTextOf(error as unknown as Record<string, unknown>);
  if (!text) return [];
  const found = new Map<string, AgentRunAnomaly>();
  for (const rule of UPSTREAM_RISK_RULES) {
    if (rule.pattern.test(text)) {
      addUnique(found, {
        kind: rule.kind,
        reason: rule.reason,
        snippet: truncate(text),
      });
    }
  }
  return [...found.values()];
};
