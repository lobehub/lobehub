import { normalizeBuiltinToolIdentifier } from '@lobechat/types';

/** What one API of a builtin tool is called, by where its call stands. */
export interface BuiltinToolApiCopy {
  /** Tense-neutral, for a call that waits for approval: "Create widget". */
  action: string;
  /** While the call runs: "Creating a widget". */
  running: string;
  /** Once it has a result: "Created a widget". */
  settled: string;
}

export interface BuiltinToolCopy {
  apis: Record<string, BuiltinToolApiCopy>;
  title: string;
}

const FALLBACK_LANGUAGE = 'en-US';

/** Tool identifier -> language -> copy. */
const builtinToolCopies: Record<string, Record<string, BuiltinToolCopy>> = {};

/**
 * Copy of builtin tools that are added by a downstream build and so have no
 * entries in the `plugin` locale files. `en-US` is what other languages fall
 * back to.
 */
export const registerBuiltinToolCopies = (
  entries: Record<string, Record<string, BuiltinToolCopy>>,
): void => {
  Object.assign(builtinToolCopies, entries);
};

export const getBuiltinToolCopy = (
  identifier: string,
  language?: string,
): BuiltinToolCopy | undefined => {
  const copies = builtinToolCopies[normalizeBuiltinToolIdentifier(identifier)];
  if (!copies) return undefined;
  return (language && copies[language]) || copies[FALLBACK_LANGUAGE];
};
