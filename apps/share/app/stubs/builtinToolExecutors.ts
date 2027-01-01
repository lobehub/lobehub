// A shared topic is read-only: tool calls render from the stored results and no
// builtin tool executor (each carrying its tool's client stack) ever runs.
const unavailable =
  (name: string) =>
  (..._args: unknown[]): never => {
    throw new Error(`${name} is not available on the share page`);
  };

export const getApiNamesForIdentifier = unavailable('getApiNamesForIdentifier');
export const getExecutor = unavailable('getExecutor');
export const getRegisteredIdentifiers = unavailable('getRegisteredIdentifiers');
export const hasExecutor = unavailable('hasExecutor');
export const invokeExecutor = unavailable('invokeExecutor');
export const registerBuiltinToolExecutors = unavailable('registerBuiltinToolExecutors');
