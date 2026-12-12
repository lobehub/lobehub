import { ChannelApiName } from '@lobechat/const';
import type { BuiltinRestrictedManifestResolver } from '@lobechat/types';

import { CredsManifest } from './manifest';
import { buildCredsSystemPrompt } from './systemRole';
import { CredsApiName } from './types';

/** What an unattended run keeps: every API but the secure form, which waits for a person. */
const unattendedApiNames = new Set<string>(
  CredsManifest.api
    .map((api) => api.name)
    .filter((name) => name !== CredsApiName.requestCredsInput),
);

const matchesExactApiSet = (apiNames: readonly string[], expected: ReadonlySet<string>) => {
  const actual = new Set(apiNames);
  return actual.size === expected.size && [...actual].every((apiName) => expected.has(apiName));
};

/**
 * An unattended run cannot hold the secure form open, so the instructions that send the model to
 * it are swapped for the way this run can still ask: the Channel's credential card when the run
 * answers in a Channel and is offered it, otherwise only saying what is missing. Any other subset
 * returns `undefined`, so the caller keeps the full instructions and names what is missing.
 */
export const resolveCredsRestrictedManifest: BuiltinRestrictedManifestResolver = ({
  allowedApiNames,
  channelApis,
  restriction,
}) => {
  if (restriction !== 'unattended' || !matchesExactApiSet(allowedApiNames, unattendedApiNames))
    return undefined;

  return {
    ...CredsManifest,
    api: CredsManifest.api.filter((api) => unattendedApiNames.has(api.name)),
    systemRole: buildCredsSystemPrompt(
      channelApis?.includes(ChannelApiName.requestCredential) ? 'channelCard' : 'none',
    ),
  };
};
