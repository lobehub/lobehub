// A model joins only after the inline visuals evaluation shows it writes valid cards and keeps
// plain-text answers plain; a newer sibling of a listed model is not assumed to qualify.
export const INLINE_VISUALS_MODEL_IDS: ReadonlySet<string> = new Set([
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-sonnet-5',
  'claude-haiku-4-5-20251001',
  'gpt-6.2-sol',
  'gpt-6-astra',
  'gpt-6-luna',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gemini-3.8-flash',
  'glm-5.3-flash',
  'deepseek-flash',
]);

export const isInlineVisualsModel = (id: string) => INLINE_VISUALS_MODEL_IDS.has(id);
