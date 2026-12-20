import type { LoopContext } from '@lobechat/types';

import type { LoopState } from './state';

/** Only a terminal rejection from the context compiler or provider may
 * offer manual compaction. Neither an HTTP status nor the raw text is proof. */
export function canCompactAfterFailure(
  state: Pick<LoopState, 'agentShare' | 'external'>,
  reason: string,
  blocked?: LoopContext['blocked'],
) {
  if (reason !== 'context_budget' || state.agentShare || state.external || !blocked) return false;
  if (blocked.source === 'provider') return true;
  return (
    blocked.input !== undefined && blocked.limit !== undefined && blocked.input > blocked.limit
  );
}

/** Only trusted quantities and enum values enter a persisted user error.
 * The provider's raw message and any local material identifiers stay out. */
export function budgetFeedback(blocked?: LoopContext['blocked']) {
  const advice = 'Shorten the input or choose a model with a larger context window.';
  if (!blocked) return 'The input exceeds the available context. ' + advice;
  const { input, limit, largest, largestKind, source } = blocked;
  const details: string[] = [];
  if (input !== undefined && limit !== undefined && input > limit) {
    const name =
      source === 'provider'
        ? 'The provider reported'
        : 'The smallest projected input is estimated at';
    const target =
      source === 'provider' ? 'input limit' : blocked.repairs ? 'repair target' : 'input budget';
    details.push(
      name +
        ' ' +
        input +
        ' input tokens, ' +
        (input - limit) +
        ' above the ' +
        target +
        ' of ' +
        limit +
        '.',
    );
  } else details.push('The provider rejected the input as too long.');
  if (largest && largestKind) {
    const label = {
      system: 'instructions',
      tools: 'tool definitions',
      exchange: 'a message exchange',
    }[largestKind];
    details.push('The largest remaining block is ' + label + ' (about ' + largest + ' tokens).');
  }
  return [...details, advice].join(' ');
}
