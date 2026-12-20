import { isRecord } from '@lobechat/utils/object';

import { invalid } from './state';

const optional = new Set(['temperature', 'top_p', 'frequency_penalty', 'presence_penalty']);

/** Restrict a downgrade to a parameter the host actually prepared. Never
 * use a request body, arbitrary parameter name or provider prose as a code. */
export function rejectedSampling(payload: object | undefined, parameter: unknown, message: string) {
  const name =
    typeof parameter === 'string'
      ? parameter
      : /unsupported (?:parameter|value)\s*:?\s*['"`]?([\w]+)/i.exec(message)?.[1];
  return name && optional.has(name) && payload && Object.hasOwn(payload, name)
    ? 'unsupported_' + name
    : undefined;
}

/** Route.optionsJson in the stored Plan is the authority. A worker may
 * omit one optional sampler. Values, the deployment alias, output bound,
 * and all other fields must match. No worker-supplied value is forwarded. */
export function selectedOptions(frozen: string | undefined, requested: string | undefined) {
  const allowed = JSON.parse(frozen || '{}') as Record<string, unknown>;
  if (!requested || requested === frozen) return allowed;
  let next: unknown;
  try {
    next = JSON.parse(requested);
  } catch {
    invalid();
  }
  if (!isRecord(next)) invalid();
  for (const [name, value] of Object.entries(next)) {
    if (!Object.hasOwn(allowed, name) || allowed[name] !== value) invalid();
  }
  const removed = Object.keys(allowed).filter((name) => !Object.hasOwn(next, name));
  if (removed.length > 1 || (removed.length && !optional.has(removed[0]))) invalid();
  if (removed.length) delete allowed[removed[0]];
  return allowed;
}
