import { EXTERNAL_AGENT_CONFIGS } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  buildExternalAgentCommandLine,
  captureExternalAgentSessionId,
  invocationFromRegistration,
  readExternalAgentReply,
} from './externalAgentInvocation';

const openclaw = EXTERNAL_AGENT_CONFIGS.find((c) => c.type === 'openclaw')!.invocation;
const hermes = EXTERNAL_AGENT_CONFIGS.find((c) => c.type === 'hermes')!.invocation;

describe('buildExternalAgentCommandLine', () => {
  it('builds the OpenClaw command line the runner used to hard-code', () => {
    expect(
      buildExternalAgentCommandLine(openclaw, { prompt: 'hi', sessionId: 'tpc_1' }).args,
    ).toEqual(['agent', '--agent', 'main', '--session-id', 'tpc_1', '--message', 'hi', '--local']);
    expect(
      buildExternalAgentCommandLine(openclaw, { agentId: 'coder', prompt: 'hi', sessionId: 's' })
        .args[2],
    ).toBe('coder');
  });

  it('builds the Hermes command line, resuming only once a session id was captured', () => {
    expect(buildExternalAgentCommandLine(hermes, { prompt: 'hi', sessionId: 's' })).toEqual({
      args: ['chat', '--query', 'hi', '--quiet', '--accept-hooks'],
    });
    expect(
      buildExternalAgentCommandLine(hermes, { prompt: 'hi', resumeId: 'abc', sessionId: 's' }).args,
    ).toEqual(['chat', '--query', 'hi', '--quiet', '--accept-hooks', '--resume', 'abc']);
  });

  it('sends the prompt to stdin when no argument takes it', () => {
    expect(
      buildExternalAgentCommandLine(
        { args: ['run', '--session', '{sessionId}'], reply: 'stdout' },
        { prompt: 'hello', sessionId: 'tpc_1' },
      ),
    ).toEqual({ args: ['run', '--session', 'tpc_1'], stdin: 'hello' });
  });

  it('inserts a prompt verbatim, never expanding placeholders or replacement patterns in it', () => {
    const prompt = 'use {sessionId} and $& literally';
    expect(
      buildExternalAgentCommandLine(
        { args: ['{prompt}'], reply: 'stdout' },
        { prompt, sessionId: 's' },
      ).args,
    ).toEqual([prompt]);
  });
});

describe('session capture and reply', () => {
  it('reads the last session id Hermes printed to stderr', () => {
    expect(
      captureExternalAgentSessionId(hermes, {
        stderr: 'warn: x\nsession_id: first\nsession_id: second\n',
        stdout: 'answer',
      }),
    ).toBe('second');
    expect(captureExternalAgentSessionId(openclaw, { stderr: 'session_id: x', stdout: '' })).toBe(
      undefined,
    );
  });

  it('drops the session line from a stdout reply that carries it', () => {
    const invocation = {
      args: [],
      reply: 'stdout' as const,
      session: { capture: '^SESSION (\\S+)$', from: 'stdout' as const },
    };
    expect(
      captureExternalAgentSessionId(invocation, { stderr: '', stdout: 'hi\nSESSION s1' }),
    ).toBe('s1');
    expect(readExternalAgentReply(invocation, '  hi there\nSESSION s1\n')).toBe('hi there');
  });

  it('ignores an invalid capture pattern instead of throwing mid-run', () => {
    const invocation = {
      args: [],
      reply: 'stdout' as const,
      session: { capture: '(', from: 'stderr' as const },
    };
    expect(captureExternalAgentSessionId(invocation, { stderr: 'x', stdout: '' })).toBeUndefined();
  });

  it('turns a registration into an invocation', () => {
    expect(
      invocationFromRegistration({
        args: ['{prompt}'],
        command: 'dot',
        reply: 'notify',
        title: 'Dot',
      }),
    ).toEqual({ args: ['{prompt}'], reply: 'notify' });
  });
});
