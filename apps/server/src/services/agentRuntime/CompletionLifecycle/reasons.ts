/** Terminal reasons after which the topic's agent may be woken again. */
export const isTopicRunSettledReason = (reason: string) =>
  reason !== 'interrupted' && reason !== 'waiting_for_human' && reason !== 'waiting_for_async_tool';

/**
 * Terminal reasons this lifecycle treats as a successful completion: the run
 * produced a deliverable, even when it was stopped by a step/cost cap rather
 * than finishing naturally. `persistCompletion` stores all three with
 * status='done', and success-side effects (assistant-content recovery,
 * file-Work registration) must cover the capped reasons too — gating them on
 * `reason === 'done'` alone silently drops capped runs' artifacts.
 */
export const isSuccessLikeCompletionReason = (reason: string): boolean =>
  reason === 'done' ||
  reason === 'max_steps' ||
  reason === 'cost_limit' ||
  reason === 'tool_call_repeat_limit';
