import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { ClaudeCodeAdapter } from './adapter';
import { ClaudeCodeLiveInput, resolveClaudeCodeLiveRuntimeEnd } from './liveInput';
import { ClaudeAgentSdkSession } from './sdkSession';

const sdkQueryMock = vi.hoisted(() => vi.fn());
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: sdkQueryMock }));

/** Recorded from Claude Code 2.1.355 behind a gateway that drops auto mode's check; it exited 1. */
const uncheckedResult = {
  api_error_status: null,
  errors: [
    'Auto mode could not check some actions Claude tried, so they did not run: Bash. To run them, use another permission mode. [auto_mode_unchecked]',
  ],
  is_error: true,
  num_turns: 2,
  permission_denials: [
    {
      auto_mode_unchecked: 'no_check_in_session',
      tool_input: { command: 'curl -X POST http://example.invalid/deploy' },
      tool_name: 'Bash',
      tool_use_id: 'toolu_01',
    },
  ],
  result: 'The command was blocked, please run it yourself.',
  subtype: 'success',
  terminal_reason: 'completed',
  type: 'result',
};

const finish = (result: Record<string, unknown>, options = {}) => {
  const adapter = new ClaudeCodeAdapter(options);
  adapter.adapt({ subtype: 'init', type: 'system' });
  return { adapter, events: adapter.adapt(result) };
};

describe('a reply with actions auto mode could not check', () => {
  it('ends the run as completed, not as an error', () => {
    const { adapter, events } = finish(uncheckedResult);

    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.at(-1)).toMatchObject({ data: {}, type: 'agent_runtime_end' });
    expect(adapter.resolveExitCode(1)).toBe(0);
    expect(adapter.resolveExitCode(137)).toBe(137);
  });

  it.each([
    ['a refusal by a verdict', { permission_denials: [{ tool_name: 'Bash' }] }],
    ['an API failure', { api_error_status: 500, result: 'API Error: 500 Internal server error' }],
    ['a run without a reply', { result: '' }],
    ['a run cut short', { subtype: 'error_max_turns' }],
  ])('still reports %s flagged is_error', (_name, change) => {
    const { adapter, events } = finish({ ...uncheckedResult, ...change });

    expect(events.at(-1)!.type).toBe('error');
    expect(adapter.resolveExitCode(1)).toBe(1);
  });

  it('reports a crash in a later turn', () => {
    const { adapter } = finish(uncheckedResult);
    adapter.adapt({ message: { content: [], id: 'msg_2' }, type: 'assistant' });

    expect(adapter.resolveExitCode(1)).toBe(1);
  });

  it('completes a live session that exits 1', () => {
    const { events } = finish(uncheckedResult, { runtimeEndStrategy: 'on-transport-close' });
    expect(events.some((event) => event.type === 'error')).toBe(false);

    const live = new ClaudeCodeLiveInput(new PassThrough());
    live.observe(`${JSON.stringify(uncheckedResult)}\n`);
    const exit = { killedByHost: false, sawError: false, signal: null };

    expect(resolveClaudeCodeLiveRuntimeEnd(live.lastTurn, { ...exit, code: 1 })).toEqual({
      reason: 'complete',
      transport: 'cli-live',
    });
    expect(resolveClaudeCodeLiveRuntimeEnd(live.lastTurn, { ...exit, code: 2 })).toBeUndefined();
  });

  it.each([
    ['completes', [uncheckedResult], true],
    ['fails when a later turn crashes', [uncheckedResult, { type: 'user' }], false],
  ])('%s over the Agent SDK, which throws on exit 1', async (_name, messages, completes) => {
    sdkQueryMock.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield { session_id: 's', subtype: 'init', type: 'system' };
        yield* messages;
        throw new Error('Claude Code returned an error result');
      },
      close: vi.fn(),
    });
    const events: string[] = [];
    const noop = () => {};
    const running = new ClaudeAgentSdkSession({
      args: [],
      commandPath: 'claude',
      cwd: tmpdir(),
      env: {} as NodeJS.ProcessEnv,
      onEvents: (batch) => {
        events.push(...batch.map((event) => event.type));
      },
      onRawMessage: noop,
      onRuntimeStatus: noop,
      onSessionId: noop,
      onStderr: noop,
      operationId: 'op',
      sessionId: 's',
      stdinPayload: `${JSON.stringify({ message: { content: 'go', role: 'user' }, type: 'user' })}\n`,
    }).run();

    if (completes) await running;
    else await expect(running).rejects.toThrow('error result');
    expect(events.includes('agent_runtime_end')).toBe(completes);
    expect(events).not.toContain('error');
  });
});
