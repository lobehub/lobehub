import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import type * as os from 'node:os';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { spawnAgent } from './spawnAgent';

const spawnCalls: Array<{ args: string[]; command: string }> = [];
let nextFakeProc: any = null;

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof childProcess>('node:child_process');
  return {
    ...actual,
    spawn: vi.fn((command: string, args: string[]) => {
      spawnCalls.push({ args, command });
      return nextFakeProc;
    }),
  };
});

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => 'linux') };
});

const line = (message: Record<string, unknown>) => `${JSON.stringify(message)}\n`;

const assistantText = (id: string, text: string) =>
  line({
    message: {
      content: [{ text, type: 'text' }],
      id,
      model: 'claude-sonnet-4-6',
      role: 'assistant',
    },
    type: 'assistant',
  });

/** A Claude Code child whose stdout the test drives and whose stdin it reads. */
const createLiveProc = () => {
  const proc = new EventEmitter() as any;
  const stdin = new PassThrough();
  const stdinLines: any[] = [];
  let stdinEnded = false;
  stdin.on('data', (chunk: Buffer) => {
    for (const raw of chunk.toString().split('\n')) if (raw) stdinLines.push(JSON.parse(raw));
  });
  stdin.on('finish', () => {
    stdinEnded = true;
  });
  proc.stdin = stdin;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = vi.fn();
  proc.pid = 4321;

  return {
    emit: (chunk: string) => proc.stdout.write(chunk),
    exit: (code: number) => {
      proc.stdout.end();
      proc.stderr.end();
      proc.emit('exit', code, null);
    },
    proc,
    get stdinEnded() {
      return stdinEnded;
    },
    stdinLines,
  };
};

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

describe('spawnAgent live input (Claude Code)', () => {
  beforeEach(() => {
    spawnCalls.length = 0;
  });

  afterEach(() => {
    nextFakeProc = null;
  });

  it('delivers a mid-run message and reports runtime end once, at process exit', async () => {
    const fake = createLiveProc();
    nextFakeProc = fake.proc;

    const handle = await spawnAgent({
      agentType: 'claude-code',
      liveInput: true,
      operationId: 'op-live',
      prompt: 'split the files',
    });
    const events: any[] = [];
    const drained = (async () => {
      for await (const event of handle.events) events.push(event);
    })();

    expect(spawnCalls[0].args).toContain('--replay-user-messages');
    await tick();
    const firstUuid = fake.stdinLines[0].uuid;
    expect(fake.stdinLines[0]).toMatchObject({
      message: { content: [{ text: 'split the files', type: 'text' }] },
      type: 'user',
      uuid: expect.any(String),
    });

    // First turn ends while a background agent is still running.
    fake.emit(
      line({ model: 'claude-sonnet-4-6', session_id: 'cc-1', subtype: 'init', type: 'system' }),
    );
    fake.emit(line({ isReplay: true, message: { content: [] }, type: 'user', uuid: firstUuid }));
    fake.emit(assistantText('msg_1', 'started the agents'));
    fake.emit(
      line({ subtype: 'task_started', task_id: 't-1', tool_use_id: 'tu-1', type: 'system' }),
    );
    fake.emit(line({ is_error: false, result: 'started', subtype: 'success', type: 'result' }));
    await tick();

    expect(fake.stdinEnded).toBe(false);
    expect(events.some((event) => event.type === 'agent_runtime_end')).toBe(false);

    await expect(handle.sendUserMessage!('also open the PRs', { uuid: 'u-2' })).resolves.toBe(true);
    await tick();
    expect(fake.stdinLines[1]).toMatchObject({
      message: { content: [{ text: 'also open the PRs', type: 'text' }] },
      uuid: 'u-2',
    });

    fake.emit(line({ isReplay: true, message: { content: [] }, type: 'user', uuid: 'u-2' }));
    fake.emit(assistantText('msg_2', 'will do'));
    fake.emit(line({ subtype: 'task_notification', task_id: 't-1', type: 'system' }));
    fake.emit(line({ is_error: false, result: 'done', subtype: 'success', type: 'result' }));
    await tick();

    expect(fake.stdinEnded).toBe(true);
    await expect(handle.sendUserMessage!('too late')).resolves.toBe(false);

    fake.exit(0);
    await drained;

    const runtimeEnds = events.filter((event) => event.type === 'agent_runtime_end');
    expect(runtimeEnds).toHaveLength(1);
    expect(events.at(-1)?.type).toBe('agent_runtime_end');
  });

  // ROOT CAUSE:
  // The live handle never declared that it takes uploaded images, so the CLI polled
  // without `acceptsImageAttachments` and the server held every follow-up with an
  // uploaded image until the Claude Code run ended.
  /** @example A follow-up with an uploaded image joins the running Claude Code session. */
  it('takes an uploaded image with a mid-run message', async () => {
    const fake = createLiveProc();
    nextFakeProc = fake.proc;
    const handle = await spawnAgent({
      agentType: 'claude-code',
      liveInput: true,
      operationId: 'op-live',
      prompt: 'review the layout',
    });
    const drained = (async () => {
      for await (const _event of handle.events) {
        /* Drain the event contract. */
      }
    })();
    await tick();

    /** @example The CLI asks the server for follow-ups with uploaded images too. */
    expect(handle.supportsSteerImageAttachments).toBe(true);
    await expect(
      handle.sendUserMessage!(
        [
          { text: 'this screen is broken', type: 'text' },
          {
            source: { data: 'iVBORw0KGgo=', mediaType: 'image/png', type: 'base64' },
            type: 'image',
          },
        ],
        { uuid: 'u-image' },
      ),
    ).resolves.toBe(true);
    await tick();
    /** @example The image reaches Claude Code as an image block of the same message. */
    expect(fake.stdinLines[1]).toMatchObject({
      message: {
        content: [
          { text: 'this screen is broken', type: 'text' },
          {
            source: { data: 'iVBORw0KGgo=', media_type: 'image/png', type: 'base64' },
            type: 'image',
          },
        ],
      },
      uuid: 'u-image',
    });

    fake.exit(0);
    await drained;
  });

  /** @example A one-shot Claude Code run has no way in, so it claims no image follow-ups. */
  it('does not take image follow-ups without live input', async () => {
    const fake = createLiveProc();
    nextFakeProc = fake.proc;
    const handle = await spawnAgent({
      agentType: 'claude-code',
      operationId: 'op-oneshot',
      prompt: 'task',
    });

    expect(handle.supportsSteerImageAttachments).toBeUndefined();
    fake.exit(0);
    for await (const _event of handle.events) {
      /* Drain the event contract. */
    }
  });

  const runToExit = async (results: Record<string, unknown>[], exitCode: number) => {
    const fake = createLiveProc();
    nextFakeProc = fake.proc;
    const handle = await spawnAgent({
      agentType: 'claude-code',
      liveInput: true,
      operationId: 'op-live',
      prompt: 'task',
    });
    const events: any[] = [];
    const drained = (async () => {
      for await (const event of handle.events) events.push(event);
    })();
    await tick();

    fake.emit(
      line({
        isReplay: true,
        message: { content: [] },
        type: 'user',
        uuid: fake.stdinLines[0].uuid,
      }),
    );
    for (const result of results) fake.emit(line({ type: 'result', ...result }));
    await tick();
    fake.exit(exitCode);
    await drained;
    return events.filter((event) => event.type === 'agent_runtime_end');
  };

  /** Ends stdout on a final record with no trailing newline. */
  const runToExitUnterminated = async (records: Record<string, unknown>[], exitCode: number) => {
    const fake = createLiveProc();
    nextFakeProc = fake.proc;
    const handle = await spawnAgent({
      agentType: 'claude-code',
      liveInput: true,
      operationId: 'op-live',
      prompt: 'task',
    });
    const events: any[] = [];
    const drained = (async () => {
      for await (const event of handle.events) events.push(event);
    })();
    await tick();

    const uuid = fake.stdinLines[0].uuid;
    fake.emit(line({ isReplay: true, message: { content: [] }, type: 'user', uuid }));
    const body = records.map((record) => JSON.stringify(record)).join('\n');
    fake.emit(body);
    await tick();
    fake.exit(exitCode);
    await drained;
    return events;
  };

  it('completes a run whose final result has no trailing newline', async () => {
    const events = await runToExitUnterminated(
      [{ is_error: false, result: 'done', subtype: 'success', type: 'result' }],
      0,
    );

    expect(events.filter((event) => event.type === 'agent_runtime_end')).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ reason: 'complete' }) }),
    ]);
  });

  it('does not report completion when an unterminated final result is an error', async () => {
    const events = await runToExitUnterminated(
      [
        { is_error: false, result: 'first', subtype: 'success', type: 'result' },
        { is_error: true, result: 'API Error: 500 boom', subtype: 'success', type: 'result' },
      ],
      0,
    );

    expect(events.some((event) => event.type === 'error')).toBe(true);
    expect(events.some((event) => event.type === 'agent_runtime_end')).toBe(false);
  });

  it('does not report completion when the CLI exits nonzero after a finished turn', async () => {
    await expect(
      runToExit([{ is_error: false, result: 'done', subtype: 'success' }], 1),
    ).resolves.toEqual([]);
  });

  // Print mode exits 1 after an interrupted last turn (observed with Claude Code 2.1.282).
  it.each([0, 1])(
    'ends a run whose last turn was interrupted as interrupted, not complete (exit %i)',
    async (exitCode) => {
      const [end] = await runToExit(
        [
          {
            is_error: true,
            subtype: 'error_during_execution',
            terminal_reason: 'aborted_streaming',
          },
        ],
        exitCode,
      );

      expect(end.data).toMatchObject({
        kind: 'aborted',
        reason: 'interrupted',
        terminalReason: 'aborted_streaming',
      });
    },
  );

  // Claude Code 2.1.355 flags the finished reply and exits 1.
  it('completes a run whose reply has actions auto mode could not check', async () => {
    const unchecked = {
      is_error: true,
      permission_denials: [{ auto_mode_unchecked: 'no_check_in_session', tool_name: 'Bash' }],
      result: 'Please run it yourself.',
      subtype: 'success',
      terminal_reason: 'completed',
    };

    const [end] = await runToExit([unchecked], 1);
    expect(end.data).toMatchObject({ reason: 'complete' });
    await expect(
      runToExit([unchecked, { session_id: 'cc-1', subtype: 'init', type: 'system' }], 1),
    ).resolves.toEqual([]);
  });

  it('does not report a stale interrupt when a later turn crashes before its result', async () => {
    await expect(
      runToExit(
        [
          {
            is_error: true,
            subtype: 'error_during_execution',
            terminal_reason: 'aborted_streaming',
          },
          // A background task's callback opens a new turn, then the CLI dies.
          { model: 'claude-sonnet-4-6', session_id: 'cc-1', subtype: 'init', type: 'system' },
        ],
        1,
      ),
    ).resolves.toEqual([]);
  });

  it('completes when a turn after an interrupt finishes normally', async () => {
    const [end] = await runToExit(
      [
        { is_error: true, subtype: 'error_during_execution', terminal_reason: 'aborted_streaming' },
        { is_error: false, result: 'done', subtype: 'success' },
      ],
      0,
    );

    expect(end.data).toMatchObject({ reason: 'complete' });
  });

  it('groups the summary after a background Bash completes under the tool that started it', async () => {
    const fake = createLiveProc();
    nextFakeProc = fake.proc;
    const handle = await spawnAgent({
      agentType: 'claude-code',
      liveInput: true,
      operationId: 'op-live',
      prompt: 'run it in the background',
    });
    const events: any[] = [];
    const drained = (async () => {
      for await (const event of handle.events) events.push(event);
    })();
    await tick();

    fake.emit(
      line({ model: 'claude-sonnet-4-6', session_id: 'cc-1', subtype: 'init', type: 'system' }),
    );
    fake.emit(
      line({
        message: {
          content: [
            {
              id: 'toolu_bash',
              input: { command: 'sleep 1 && echo done', run_in_background: true },
              name: 'Bash',
              type: 'tool_use',
            },
          ],
          id: 'msg_01',
        },
        type: 'assistant',
      }),
    );
    fake.emit(
      line({ subtype: 'task_started', task_id: 't-1', tool_use_id: 'toolu_bash', type: 'system' }),
    );
    fake.emit(
      line({
        message: {
          content: [{ content: 'started', tool_use_id: 'toolu_bash', type: 'tool_result' }],
        },
        type: 'user',
      }),
    );
    fake.emit(line({ is_error: false, result: 'started', subtype: 'success', type: 'result' }));
    fake.emit(line({ subtype: 'task_notification', task_id: 't-1', type: 'system' }));
    fake.emit(
      line({
        event: { message: { id: 'msg_02', model: 'claude-sonnet-4-6' }, type: 'message_start' },
        type: 'stream_event',
      }),
    );
    await tick();
    fake.exit(0);
    await drained;

    const summary = events.find(
      (event) => event.type === 'stream_start' && event.data?.messageId === 'msg_02',
    );
    expect(summary?.data.externalSignal).toEqual({
      sourceToolCallId: 'toolu_bash',
      sourceToolName: 'Bash',
      type: 'task-completion',
    });
  });

  it('interrupts only the current turn through a control request', async () => {
    const fake = createLiveProc();
    nextFakeProc = fake.proc;

    const handle = await spawnAgent({
      agentType: 'claude-code',
      liveInput: true,
      operationId: 'op-live',
      prompt: 'long task',
    });

    expect(handle.interruptTurn!()).toBe(true);
    await tick();

    expect(fake.stdinLines[1]).toMatchObject({
      request: { subtype: 'interrupt' },
      type: 'control_request',
    });
    expect(fake.proc.kill).not.toHaveBeenCalled();
    fake.exit(0);
  });

  it('writes a generic control request into the live session', async () => {
    const fake = createLiveProc();
    nextFakeProc = fake.proc;

    const handle = await spawnAgent({
      agentType: 'claude-code',
      liveInput: true,
      operationId: 'op-live',
      prompt: 'long task',
    });

    const sent = handle.sendControlRequest!({ subtype: 'stop_task', task_id: 't-1' });
    await tick();

    expect(fake.stdinLines[1]).toEqual({
      request: { subtype: 'stop_task', task_id: 't-1' },
      request_id: sent!.requestId,
      type: 'control_request',
    });
    fake.exit(0);
  });

  it('starts Claude Code while an attached image is still downloading', async () => {
    // Regression: the image was fetched and base64-encoded before Claude Code
    // was spawned, so a dispatched run with one screenshot paid the download
    // (~2s) and then Claude Code's whole boot (~2.5s) back to back.
    const fake = createLiveProc();
    nextFakeProc = fake.proc;
    let respond!: (response: Response) => void;
    const fetcher = vi.fn(() => new Promise<Response>((resolve) => (respond = resolve)));

    const spawning = spawnAgent({
      agentType: 'claude-code',
      inputOptions: { fetcher: fetcher as unknown as typeof fetch },
      liveInput: true,
      operationId: 'op-image',
      prompt: [
        { text: 'what is this?', type: 'text' },
        { source: { type: 'url', url: 'https://files.example/shot.png' }, type: 'image' },
      ],
    });
    await tick();

    expect(spawnCalls).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fake.stdinLines).toEqual([]);

    respond(new Response(Buffer.from('png-bytes'), { headers: { 'content-type': 'image/png' } }));
    await spawning;
    await tick();

    expect(fake.stdinLines[0].message.content).toEqual([
      { text: 'what is this?', type: 'text' },
      {
        source: {
          data: Buffer.from('png-bytes').toString('base64'),
          media_type: 'image/png',
          type: 'base64',
        },
        type: 'image',
      },
    ]);
    fake.exit(0);
  });

  it('stops the started process and fails the spawn when an image cannot be downloaded', async () => {
    const fake = createLiveProc();
    fake.proc.kill = vi.fn(() => fake.exit(143));
    nextFakeProc = fake.proc;

    await expect(
      spawnAgent({
        agentType: 'claude-code',
        detached: false,
        inputOptions: {
          fetcher: (async () =>
            new Response(null, { status: 404, statusText: 'Not Found' })) as typeof fetch,
        },
        liveInput: true,
        operationId: 'op-image-404',
        prompt: [{ source: { type: 'url', url: 'https://files.example/gone.png' }, type: 'image' }],
      }),
    ).rejects.toThrow('Failed to fetch image at https://files.example/gone.png: 404 Not Found');

    expect(fake.proc.kill).toHaveBeenCalledWith('SIGTERM');
    expect(fake.stdinLines).toEqual([]);
  });

  it('SIGKILLs a process that ignores SIGTERM after its image failed', async () => {
    vi.useFakeTimers();
    try {
      const fake = createLiveProc();
      fake.proc.kill = vi.fn((signal: NodeJS.Signals) => {
        // Like Node: a delivered signal marks it killed before it exits.
        fake.proc.killed = true;
        if (signal === 'SIGKILL') fake.exit(137);
      });
      nextFakeProc = fake.proc;

      const failed = expect(
        spawnAgent({
          agentType: 'claude-code',
          detached: false,
          inputOptions: {
            fetcher: (async () =>
              new Response(null, { status: 404, statusText: 'Not Found' })) as typeof fetch,
          },
          liveInput: true,
          operationId: 'op-image-stuck',
          prompt: [
            { source: { type: 'url', url: 'https://files.example/gone.png' }, type: 'image' },
          ],
        }),
      ).rejects.toThrow('404 Not Found');
      await vi.advanceTimersByTimeAsync(5000);
      await failed;

      expect(fake.proc.kill).toHaveBeenNthCalledWith(1, 'SIGTERM');
      expect(fake.proc.kill).toHaveBeenNthCalledWith(2, 'SIGKILL');
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns at once when the process is cancelled while its image downloads', async () => {
    // On a connected device the wrapper's process group delivers the cancel
    // to Claude Code itself; the run must end now, not after the download.
    const fake = createLiveProc();
    nextFakeProc = fake.proc;
    const fetcher = vi.fn(() => new Promise<Response>(() => {}));

    const spawning = spawnAgent({
      agentType: 'claude-code',
      detached: false,
      inputOptions: { fetcher: fetcher as unknown as typeof fetch },
      liveInput: true,
      operationId: 'op-image-cancel',
      prompt: [{ source: { type: 'url', url: 'https://files.example/slow.png' }, type: 'image' }],
    });
    await tick();
    fake.proc.stdout.end();
    fake.proc.stderr.end();
    fake.proc.emit('exit', null, 'SIGTERM');

    const handle = await spawning;
    await expect(handle.exit).resolves.toMatchObject({ signal: 'SIGTERM' });
    expect(fake.stdinLines).toEqual([]);
  });

  it('keeps the output of a process that exits while its image downloads', async () => {
    // Regression: Node drains a child's unread stdout and stderr when it
    // exits, so listeners attached after the download lost its output and
    // the `end` that finishes `events`, and the caller waited forever.
    const fake = createLiveProc();
    nextFakeProc = fake.proc;
    const fetcher = vi.fn(() => new Promise<Response>(() => {}));

    const spawning = spawnAgent({
      agentType: 'claude-code',
      detached: false,
      inputOptions: { fetcher: fetcher as unknown as typeof fetch },
      liveInput: true,
      operationId: 'op-image-exit',
      prompt: [{ source: { type: 'url', url: 'https://files.example/slow.png' }, type: 'image' }],
    });
    await tick();
    fake.emit(assistantText('msg_1', 'failed to start'));
    fake.proc.stderr.write('Invalid API key\n');
    fake.proc.stdout.end();
    fake.proc.stderr.end();
    // Node's `flushStdio` resumes the unread streams on the tick after
    // `exit`, ahead of the promise continuations that observe the exit.
    fake.proc.stdout.resume();
    fake.proc.stderr.resume();
    await tick();
    fake.proc.emit('exit', 1, null);

    const handle = await spawning;
    const stderr = (async () => {
      let text = '';
      for await (const chunk of handle.stderr) text += chunk.toString();
      return text;
    })();
    const events: any[] = [];
    const drained = (async () => {
      for await (const event of handle.events) events.push(event);
      return 'ended';
    })();

    await expect(
      Promise.race([drained, new Promise((resolve) => setTimeout(() => resolve('hung'), 500))]),
    ).resolves.toBe('ended');
    expect(JSON.stringify(events)).toContain('failed to start');
    await expect(stderr).resolves.toBe('Invalid API key\n');
  });

  it('leaves non-live runs with one-shot stdin and no live controls', async () => {
    const fake = createLiveProc();
    nextFakeProc = fake.proc;

    const handle = await spawnAgent({
      agentType: 'claude-code',
      operationId: 'op-once',
      prompt: 'once',
    });
    await tick();

    expect(spawnCalls[0].args).not.toContain('--replay-user-messages');
    expect(fake.stdinEnded).toBe(true);
    expect(handle.sendUserMessage).toBeUndefined();
    expect(handle.interruptTurn).toBeUndefined();
    expect(handle.sendControlRequest).toBeUndefined();
    fake.exit(0);
  });
});
