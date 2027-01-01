import type { StreamPairingState } from '@lobechat/electron-client-ipc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConsentChoice, ConsentPrompt } from '../../consent/desktopConsent';
import { StreamPairing } from '../pairing';
import { INVITE_TTL_MS, PairInvites } from '../pairInvites';
import { PAIR_TIMEOUT_MS } from '../pairSessions';

const prompt: ConsentPrompt = {
  code: '503091',
  kind: 'ask',
  offerAlways: false,
  scope: 'pair',
  unverified: false,
  viewerName: 'Air',
};

const setup = () => {
  let next = 0;
  const sent: unknown[] = [];
  const invites = new PairInvites({
    newId: () => `invite-${++next}`,
    ownName: () => 'Studio',
    send: (signal) => sent.push(signal),
  });
  const states: StreamPairingState[] = [];
  const askPanel = vi.fn(
    async (_prompt: ConsentPrompt, _ended?: AbortSignal) => 'deny' as ConsentChoice,
  );
  let invitedAnswer: ((choice: ConsentChoice | undefined) => void) | undefined;
  const invitedPanels: Array<{ code: string; host: string; signal: AbortSignal }> = [];
  const showInvitedPanel = vi.fn(
    (panel: { code: string; host: string }, signal: AbortSignal) =>
      new Promise<ConsentChoice | undefined>((resolve) => {
        invitedPanels.push({ ...panel, signal });
        invitedAnswer = resolve;
      }),
  );
  const notify = vi.fn();
  const startPair = vi.fn((_deviceId: string, options: { sessionId?: string } = {}) => ({
    sessionId: options.sessionId ?? 'pair-1',
  }));
  const cancelPair = vi.fn();
  const pairing = new StreamPairing({
    askPanel,
    broadcast: (state) => states.push(state),
    cancelPair,
    invites,
    notify,
    showInvitedPanel,
    startPair,
  });
  return {
    answerInvited: (choice: ConsentChoice | undefined) => invitedAnswer?.(choice),
    askPanel,
    cancelPair,
    invitedPanels,
    notify,
    pairing,
    sent,
    startPair,
    states,
  };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('StreamPairing, inviting', () => {
  it('never asks about a pairing that answers an invite cancelled here', async () => {
    const { askPanel, pairing } = setup();
    pairing.invite('air');
    pairing.cancel('invite-1');
    expect(await pairing.ask('air', prompt)).toBe('deny');
    expect(askPanel).not.toHaveBeenCalled();
  });

  it('fails an invite the gateway turned down, with its reason, at once', () => {
    const { pairing, states } = setup();
    pairing.invite('air');
    pairing.onInviteRejected('invite-1', 'air', 'target_offline');
    expect(states.at(-1)).toEqual({
      deviceId: 'air',
      reason: 'target_offline',
      role: 'host',
      sessionId: 'invite-1',
      stage: 'failed',
    });
    const count = states.length;
    vi.advanceTimersByTime(INVITE_TTL_MS + 1);
    expect(states).toHaveLength(count);
    pairing.onInviteRejected('invite-1', 'air', 'target_offline');
    expect(states).toHaveLength(count);
  });

  it('asks in this window, where the person who invited is, and says when it is done', async () => {
    const { askPanel, pairing, states } = setup();
    expect(pairing.invite('air')).toEqual({ sessionId: 'invite-1' });
    expect(states.at(-1)).toEqual({
      deviceId: 'air',
      role: 'host',
      sessionId: 'invite-1',
      stage: 'waiting',
    });
    const asking = pairing.ask('air', prompt);
    expect(states.at(-1)).toEqual({
      code: '503091',
      deviceId: 'air',
      requestId: 1,
      role: 'host',
      sessionId: 'invite-1',
      stage: 'confirm',
    });
    pairing.answer(1, 'allow');
    await expect(asking).resolves.toBe('allow');
    expect(askPanel).not.toHaveBeenCalled();
    pairing.settled('air', true);
    expect(states.at(-1)).toMatchObject({ role: 'host', sessionId: 'invite-1', stage: 'paired' });
  });

  it('asks in the consent panel a pairing nobody here invited', async () => {
    const { askPanel, pairing, states } = setup();
    await pairing.ask('air', prompt);
    expect(askPanel).toHaveBeenCalledWith(prompt, undefined);
    pairing.settled('air', false);
    expect(states).toEqual([]);
    // Allowed there: the windows refresh who is paired.
    pairing.settled('air', true);
    expect(states).toEqual([{ deviceId: 'air', role: 'host', sessionId: '', stage: 'paired' }]);
  });

  it('gives up an invite nobody answered, and one the person here cancelled', async () => {
    const unanswered = setup();
    unanswered.pairing.invite('air');
    vi.advanceTimersByTime(INVITE_TTL_MS);
    expect(unanswered.states.at(-1)).toMatchObject({ reason: 'no_answer', stage: 'failed' });
    // The pairing it started may still come: declined without asking. Later ones are asked.
    expect(await unanswered.pairing.ask('air', prompt)).toBe('deny');
    expect(unanswered.askPanel).not.toHaveBeenCalled();
    vi.advanceTimersByTime(PAIR_TIMEOUT_MS + 1);
    unanswered.pairing.invite('mini');
    unanswered.pairing.cancel('invite-2');
    await unanswered.pairing.ask('air', prompt);
    expect(unanswered.askPanel).toHaveBeenCalledTimes(1);

    const cancelled = setup();
    const { sessionId } = cancelled.pairing.invite('air');
    const asking = cancelled.pairing.ask('air', prompt);
    cancelled.pairing.cancel(sessionId);
    await expect(asking).resolves.toBe('deny');
  });
});

describe('StreamPairing, invited', () => {
  it('opens the pairing session asked for, shows the digits, and says when it is paired', () => {
    const { invitedPanels, notify, pairing, startPair, states } = setup();
    pairing.onInvite('studio', 'invite-9', { name: 'Studio', purpose: 'pair' });
    expect(startPair).toHaveBeenCalledWith('studio', { sessionId: 'invite-9' });
    pairing.onPairChange({
      deviceId: 'studio',
      sessionId: 'invite-9',
      stage: { stage: 'connecting' },
    });
    expect(invitedPanels).toEqual([]);
    pairing.onPairChange({
      deviceId: 'studio',
      sessionId: 'invite-9',
      stage: { code: '503091', stage: 'code' },
    });
    expect(invitedPanels).toEqual([
      { code: '503091', host: 'Studio', signal: expect.any(AbortSignal) },
    ]);
    pairing.onPairChange({ deviceId: 'studio', sessionId: 'invite-9', stage: { stage: 'paired' } });
    expect(invitedPanels[0].signal.aborted).toBe(true);
    expect(notify).toHaveBeenCalledWith('paired', 'Studio', undefined);
    expect(states.at(-1)).toMatchObject({ role: 'viewer', sessionId: 'invite-9', stage: 'paired' });
  });

  it('cancels the pairing when the person here cancels it in the panel', async () => {
    const { answerInvited, cancelPair, pairing } = setup();
    pairing.onInvite('studio', 'invite-9', { name: 'Studio', purpose: 'pair' });
    pairing.onPairChange({
      deviceId: 'studio',
      sessionId: 'invite-9',
      stage: { code: '503091', stage: 'code' },
    });
    answerInvited('deny');
    await vi.runAllTimersAsync();
    expect(cancelPair).toHaveBeenCalledWith('invite-9');
  });

  it('ignores an invite that is not to pair, and a name too long to be one', () => {
    const { invitedPanels, pairing, startPair } = setup();
    pairing.onInvite('studio', 'invite-9', { purpose: 'stream' });
    expect(startPair).not.toHaveBeenCalled();
    pairing.onInvite('studio', 'invite-10', { name: 'x'.repeat(500), purpose: 'pair' });
    pairing.onPairChange({
      deviceId: 'studio',
      sessionId: 'invite-10',
      stage: { code: '503091', stage: 'code' },
    });
    expect(invitedPanels[0].host).toBe('studio');
  });
});
