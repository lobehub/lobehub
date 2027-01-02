/**
 * The variables that are set, for APIs typed `Record<string, string>`. `spawn` skips an
 * `undefined` value anyway, so this drops nothing a child would have seen.
 */
export const definedEnv = (env: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
