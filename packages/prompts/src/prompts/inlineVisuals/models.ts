// Models the inline visuals evaluation caught drawing visuals into plain-text answers. Every
// other model, including future ones, gets the guide.
const failedModelIds: ReadonlySet<string> = new Set(['gemini-3.5-flash', 'gpt-5.4-nano']);

export const isInlineVisualsModel = (model: string) => !failedModelIds.has(model);
