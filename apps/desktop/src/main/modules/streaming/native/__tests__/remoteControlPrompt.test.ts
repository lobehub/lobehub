import { describe, expect, it } from 'vitest';

import { RemoteControlPrompt, type RemoteControlPromptDeps } from '../remoteControlPrompt';

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};

const setup = (overrides: Partial<RemoteControlPromptDeps> = {}) => {
  let time = 0;
  const answer = deferred<boolean>();
  const asked: Array<string | undefined> = [];
  const approved: string[] = [];
  let enabled = 0;
  const prompt = new RemoteControlPrompt({
    approve: (viewer) => approved.push(viewer),
    ask: (name) => {
      asked.push(name);
      return answer.promise;
    },
    enable: async () => {
      enabled += 1;
      return { ok: true };
    },
    now: () => time,
    viewerName: (viewer) => (viewer === 'studio' ? 'Mac Studio' : undefined),
    ...overrides,
  });
  return {
    answer,
    approved,
    asked,
    enabled: () => enabled,
    prompt,
    tick: (ms: number) => (time += ms),
  };
};

describe('RemoteControlPrompt', () => {
  it('asks the person at the PC once, and has viewers wait while it asks', () => {
    const { asked, prompt } = setup();
    expect(prompt.refuse('studio', 'remote_control_off')).toBe('remote_control_asking');
    expect(prompt.refuse('studio', 'remote_control_off')).toBe('remote_control_asking');
    expect(prompt.refuse('laptop', 'remote_control_off')).toBe('remote_control_asking');
    expect(asked).toEqual(['Mac Studio']);
  });

  it('turns remote control on when allowed, lets that viewer in, and keeps viewers waiting while it starts', async () => {
    const { answer, approved, enabled, prompt, tick } = setup();
    prompt.refuse('studio', 'remote_control_off');
    answer.resolve(true);
    await prompt.settled();
    expect(enabled()).toBe(1);
    expect(approved).toEqual(['studio']);
    // The service's publisher is not on the gateway yet: this app still gets the opens.
    expect(prompt.refuse('studio', 'remote_control_unreachable')).toBe('remote_control_asking');
    tick(120_000);
    expect(prompt.refuse('studio', 'remote_control_unreachable')).toBe(
      'remote_control_unreachable',
    );
  });

  it('turns a viewer down for a while after the person said no, without asking again', async () => {
    const { answer, asked, enabled, prompt, tick } = setup();
    prompt.refuse('studio', 'remote_control_off');
    answer.resolve(false);
    await prompt.settled();
    expect(enabled()).toBe(0);
    expect(prompt.refuse('studio', 'remote_control_off')).toBe('remote_control_declined');
    expect(asked).toHaveLength(1);
    tick(5 * 60_000 + 1);
    expect(prompt.refuse('studio', 'remote_control_off')).toBe('remote_control_asking');
    expect(asked).toHaveLength(2);
  });

  it('counts no answer in time as a no', async () => {
    const { prompt } = setup({
      answerMs: 5,
      ask: (_name, signal) =>
        new Promise((resolve) => signal.addEventListener('abort', () => resolve(true))),
    });
    prompt.refuse('studio', 'remote_control_off');
    await prompt.settled();
    expect(prompt.refuse('studio', 'remote_control_off')).toBe('remote_control_declined');
  });

  it('says why when Windows did not let it turn on', async () => {
    const denied = setup({ enable: async () => ({ ok: false, reason: 'denied' }) });
    denied.prompt.refuse('studio', 'remote_control_off');
    denied.answer.resolve(true);
    await denied.prompt.settled();
    expect(denied.prompt.refuse('studio', 'remote_control_off')).toBe('remote_control_declined');

    const failed = setup({ enable: async () => ({ ok: false, reason: 'failed' }) });
    failed.prompt.refuse('studio', 'remote_control_off');
    failed.answer.resolve(true);
    await failed.prompt.settled();
    expect(failed.prompt.refuse('studio', 'remote_control_off')).toBe('remote_control_failed');
    expect(failed.approved).toEqual([]);
  });

  it('asks again for this account when remote control was turned on for another', () => {
    const { asked, prompt } = setup();
    expect(prompt.refuse('studio', 'remote_control_other_account')).toBe('remote_control_asking');
    expect(asked).toHaveLength(1);
  });

  it('leaves what a question cannot fix as it is', () => {
    const { asked, prompt } = setup();
    expect(prompt.refuse('studio', 'remote_control_other_user')).toBe('remote_control_other_user');
    expect(prompt.refuse('studio', 'remote_control_outdated')).toBe('remote_control_outdated');
    expect(prompt.refuse('studio', 'remote_control_unreachable')).toBe(
      'remote_control_unreachable',
    );
    expect(asked).toEqual([]);
  });
});
