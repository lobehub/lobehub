import { describe, expect, it, vi } from 'vitest';

import type { ClaudeCodeControlResponse } from './liveInput';
import {
  createMcpStatusRedactingTee,
  isMcpStartupSettled,
  MCP_STARTUP_DISCOVERY_MS,
  parseMcpStatusResponse,
  waitForClaudeCodeMcpStartup,
} from './mcpStartupWait';

const status = (...servers: Record<string, unknown>[]): ClaudeCodeControlResponse => ({
  response: { mcpServers: servers },
  subtype: 'success',
});

/** A Claude Code that answers each `mcp_status` with the next scripted list; the clock advances 500ms per answer. */
const scripted = (answers: ClaudeCodeControlResponse[]) => {
  let clock = 0;
  let i = 0;
  const sendControlRequest = vi.fn(() => {
    const answer = answers[Math.min(i++, answers.length - 1)];
    clock += 500;
    return { requestId: String(i), response: Promise.resolve(answer) };
  });
  return { now: () => clock, sendControlRequest };
};

describe('parseMcpStatusResponse', () => {
  it('keeps only name, status and scope, never the config carrying credentials', () => {
    const servers = parseMcpStatusResponse(
      status({
        config: { headers: { 'x-api-key': 'secret' }, type: 'http', url: 'https://x' },
        name: 'exa',
        scope: 'user',
        status: 'pending',
      }),
    );

    expect(servers).toEqual([{ name: 'exa', scope: 'user', status: 'pending' }]);
    expect(JSON.stringify(servers)).not.toContain('secret');
  });

  it('has no list for an error answer', () => {
    expect(parseMcpStatusResponse({ error: 'unknown subtype', subtype: 'error' })).toBeUndefined();
  });
});

describe('createMcpStatusRedactingTee', () => {
  it('drops server configs from mcp_status answers and passes other lines through', () => {
    const out: string[] = [];
    const tee = createMcpStatusRedactingTee((chunk) => out.push(chunk.toString()));
    const answer = JSON.stringify({
      response: {
        request_id: 'r1',
        response: {
          mcpServers: [
            { config: { headers: { 'x-api-key': 'secret' } }, name: 'exa', status: 'pending' },
          ],
        },
        subtype: 'success',
      },
      type: 'control_response',
    });
    const other = JSON.stringify({ subtype: 'init', type: 'system' });

    // Split mid-line: the answer is written once its end arrives.
    tee(Buffer.from(answer.slice(0, 40)));
    tee(Buffer.from(`${answer.slice(40)}\n${other}\n`));

    const dump = out.join('');
    expect(dump).not.toContain('secret');
    expect(JSON.parse(dump.split('\n')[0]).response.response.mcpServers).toEqual([
      { name: 'exa', status: 'pending' },
    ]);
    expect(dump.split('\n')[1]).toBe(other);
  });
});

describe('isMcpStartupSettled', () => {
  const connected = [{ name: 'lobe_cc', scope: 'dynamic', status: 'connected' }];

  it('waits while a server is pending', () => {
    expect(
      isMcpStartupSettled({
        elapsedMs: 9000,
        servers: [...connected, { name: 'exa', status: 'pending' }],
      }),
    ).toBe(false);
  });

  it('does not wait for failed or sign-in-required servers', () => {
    expect(
      isMcpStartupSettled({
        elapsedMs: 0,
        expectClaudeAiConnectors: false,
        servers: [
          ...connected,
          { name: 'a', status: 'failed' },
          { name: 'b', status: 'needs-auth' },
        ],
      }),
    ).toBe(true);
  });

  it('gives an unknown device time for its claude.ai connectors to show up', () => {
    expect(isMcpStartupSettled({ elapsedMs: 2400, servers: connected })).toBe(false);
    expect(isMcpStartupSettled({ elapsedMs: MCP_STARTUP_DISCOVERY_MS, servers: connected })).toBe(
      true,
    );
  });

  it('keeps waiting for connectors the last run on this device had', () => {
    expect(
      isMcpStartupSettled({ elapsedMs: 9000, expectClaudeAiConnectors: true, servers: connected }),
    ).toBe(false);
    expect(
      isMcpStartupSettled({
        elapsedMs: 2400,
        expectClaudeAiConnectors: true,
        servers: [...connected, { name: 'claude.ai Docs', scope: 'claudeai', status: 'connected' }],
      }),
    ).toBe(true);
  });
});

describe('waitForClaudeCodeMcpStartup', () => {
  it('settles once the connectors connect, reporting each change once', async () => {
    const lobe = { name: 'lobe_cc', scope: 'dynamic', status: 'connected' };
    const { now, sendControlRequest } = scripted([
      status(lobe),
      status(lobe),
      status(lobe, { name: 'claude.ai Docs', scope: 'claudeai', status: 'pending' }),
      status(lobe, { name: 'claude.ai Docs', scope: 'claudeai', status: 'connected' }),
    ]);
    const onProgress = vi.fn();

    const result = await waitForClaudeCodeMcpStartup({
      expectClaudeAiConnectors: true,
      now,
      onProgress,
      pollIntervalMs: 0,
      sendControlRequest,
      startedAt: 0,
    });

    expect(result.outcome).toBe('settled');
    expect(result.servers.map((s) => s.status)).toEqual(['connected', 'connected']);
    expect(onProgress).toHaveBeenCalledTimes(3);
  });

  it('gives up at the time limit', async () => {
    const { now, sendControlRequest } = scripted([status({ name: 'slow', status: 'pending' })]);

    const result = await waitForClaudeCodeMcpStartup({
      maxWaitMs: 2000,
      now,
      pollIntervalMs: 0,
      sendControlRequest,
      startedAt: 0,
    });

    expect(result.outcome).toBe('timeout');
    expect(result.servers).toEqual([{ name: 'slow', status: 'pending' }]);
  });

  it('stops when skipped', async () => {
    const controller = new AbortController();
    const { now, sendControlRequest } = scripted([status({ name: 'slow', status: 'pending' })]);

    const waiting = waitForClaudeCodeMcpStartup({
      now,
      onProgress: () => controller.abort(),
      pollIntervalMs: 1000,
      sendControlRequest,
      signal: controller.signal,
      startedAt: 0,
    });

    await expect(waiting).resolves.toMatchObject({ outcome: 'skipped' });
  });

  it('falls back when Claude Code cannot report MCP status', async () => {
    const { now, sendControlRequest } = scripted([{ error: 'unknown', subtype: 'error' }]);

    await expect(
      waitForClaudeCodeMcpStartup({ now, sendControlRequest, startedAt: 0 }),
    ).resolves.toMatchObject({ outcome: 'unsupported' });
  });

  it('does not wait for an answer past the time limit', async () => {
    vi.useFakeTimers();
    try {
      const waiting = waitForClaudeCodeMcpStartup({
        maxWaitMs: 5000,
        sendControlRequest: () => ({ requestId: '1', response: new Promise(() => {}) }),
        startedAt: Date.now(),
      });
      await vi.advanceTimersByTimeAsync(5000);

      await expect(waiting).resolves.toMatchObject({ outcome: 'unsupported' });
    } finally {
      vi.useRealTimers();
    }
  });
});
