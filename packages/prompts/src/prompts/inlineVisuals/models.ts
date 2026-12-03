// Models the inline visuals evaluation caught drawing visuals into plain-text answers or writing
// too many invalid cards. Every other model, including future ones, gets the guide.
const failedModelIds: ReadonlySet<string> = new Set([
  'gemini-3.5-flash',
  'gpt-5.4-nano',
  'claude-haiku-5-5',
  'claude-fable-5-2',
]);

export const isInlineVisualsModel = (model: string) => !failedModelIds.has(model);
