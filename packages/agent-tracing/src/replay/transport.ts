/** Usage belongs to one new model request. Never infer missing values from
 * the recorded operation, or from the judge's separate completion. */
export type ReplayUsage = {
  completionTokens?: number;
  promptTokens?: number;
  totalTokens?: number;
};

export const replayUsage = (value: unknown): ReplayUsage | undefined => {
  if (!value || typeof value !== 'object') return;
  const raw = value as Record<string, unknown>;
  const measured = (n: unknown) =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  const promptTokens = measured(raw.prompt_tokens ?? raw.input_tokens);
  const completionTokens = measured(raw.completion_tokens ?? raw.output_tokens);
  const totalTokens = measured(raw.total_tokens);
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined)
    return;
  return { promptTokens, completionTokens, totalTokens };
};

/** Credentials of a Go replay stay with the server they were made for. */
export const goReplayRequest = { redirect: 'error' } as const;

/** Replay and grading use the same authenticated, model-only route. */
export const replayChatUrl = (serverUrl: string, provider: string) => {
  if (!provider || provider === '.' || provider === '..' || /[\\/?#]/.test(provider))
    throw new Error('Invalid provider for model replay.');
  return `${serverUrl}/webapi/chat/${encodeURIComponent(provider)}`;
};
