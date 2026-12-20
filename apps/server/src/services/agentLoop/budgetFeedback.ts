import type { LoopContext } from '@lobechat/types';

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
