/** `a{b,c}d` → `abd`, `acd`. `undefined` when the braces are no plain list. */
const expandBraces = (glob: string): string[] | undefined => {
  const open = glob.indexOf('{');
  if (open === -1) return glob.includes('}') ? undefined : [glob];

  const options: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < glob.length; i++) {
    const char = glob[i];
    if (char === '{') depth++;
    else if (char === ',' && depth === 1) {
      options.push(glob.slice(start, i));
      start = i + 1;
    } else if (char === '}' && --depth === 0) {
      if (options.length === 0) return undefined;
      options.push(glob.slice(start, i));

      const expanded: string[] = [];
      for (const option of options) {
        const globs = expandBraces(glob.slice(0, open) + option + glob.slice(i + 1));
        if (!globs) return undefined;
        expanded.push(...globs);
      }
      return expanded;
    }
  }
  return undefined;
};

/**
 * The `--include` patterns of `grep` that mean the same as `glob`.
 *
 * `grep` compares them with the bare file name and knows no braces, so
 * `*.{ts,tsx}` or `src/**\/*.ts` matches no file at all and the search answers
 * "0 matches" for content that is there. `undefined` says that `grep` cannot
 * express the glob and another engine has to search.
 */
export const toGrepIncludes = (glob: string): string[] | undefined => {
  const name = glob.replace(/^(?:\*\*\/)+/, '');
  if (name.startsWith('!') || name.includes('/')) return undefined;
  return expandBraces(name);
};
