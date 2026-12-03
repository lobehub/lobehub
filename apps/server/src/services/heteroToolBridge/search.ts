/**
 * Keyword ranking for `lobehub_search`. The catalog is a few hundred entries, so a plain
 * weighted match over names and descriptions is enough and keeps results explainable.
 */

const splitWords = (value: string) =>
  value
    // camelCase and snake/kebab boundaries become word breaks: `listIssues` → `list issues`
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

export const tokenizeQuery = (query: string): string[] => [...new Set(splitWords(query))];

interface SearchableTool {
  api: string;
  description: string;
  identifier: string;
  title: string;
}

/**
 * Score one tool against a query. Name and category hits weigh most; a description hit
 * counts once per token. A query written without spaces (Chinese, or a pasted API name)
 * also matches as a whole substring.
 */
export const scoreTool = (tool: SearchableTool, query: string, tokens: string[]): number => {
  const name = splitWords(tool.api);
  const category = splitWords(`${tool.identifier} ${tool.title}`);
  const description = tool.description.toLowerCase();
  const whole = query.trim().toLowerCase();

  let score = 0;
  if (whole && tool.api.toLowerCase() === whole) score += 10;
  if (whole && `${tool.identifier}.${tool.api}`.toLowerCase() === whole) score += 10;

  for (const token of tokens) {
    if (name.includes(token)) score += 4;
    else if (name.some((word) => word.startsWith(token))) score += 2;
    if (category.includes(token)) score += 3;
    else if (category.some((word) => word.startsWith(token))) score += 1;
    if (description.includes(token)) score += 1;
  }

  if (whole.length >= 2 && tokens.length <= 1 && score === 0) {
    const haystack = `${tool.api} ${tool.title} ${tool.description}`.toLowerCase();
    if (haystack.includes(whole)) score += 1;
  }

  return score;
};
