import { describe, expect, it } from 'vitest';

import { systemPrompt } from './systemRole';

describe('Channel systemPrompt', () => {
  // How to put a card somewhere other than the answer lives with the tool that does it, so only a
  // run that has lobe-channel postMessage is told about it.
  it('tells the run how to post a card elsewhere, and that a posted card is not posted again', () => {
    expect(systemPrompt).toContain('to put a card somewhere else, draw it first, then post');
    expect(systemPrompt).toContain('neither by a later postMessage nor with your final answer');
    expect(systemPrompt).toContain('surfaceIds');
  });

  // A hand-off to an Agent of the same Channel belongs in the Channel, not in a private exchange
  // or a task the Channel cannot see.
  it('tells the run that an @mention in its answer calls an Agent of this Channel', () => {
    expect(systemPrompt).toContain('**@mentions in your answer**');
    expect(systemPrompt).toContain('not sendMessage and not a task');
    expect(systemPrompt).toContain('For an Agent that is not a member of this Channel');
  });

  // sendMessage reaches an Agent only privately; calling one in a group Channel (a project's)
  // is a postMessage with its @mention.
  it('tells the run that an @mention in postMessage calls an Agent in that Channel', () => {
    expect(systemPrompt).toContain('never in a group');
    expect(systemPrompt).toContain('an Agent is woken to answer in that Channel');
    expect(systemPrompt).toContain('Without an @mention it wakes no one');
  });
});
