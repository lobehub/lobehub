import { CLIENT_CAPABILITIES_HEADER, CLIENT_VERSION_HEADER } from '@lobechat/const';

import { cliPackageName, cliVersion } from '../pkg';

/**
 * Product/version identity that every outbound `lh` request carries.
 *
 * Servers read `User-Agent` (parseClientMetadata) and gateways read it plus the
 * X header built from {@link CLIENT_VERSION_HEADER}; together they let a
 * capability be gated behind a minimum CLI version without a protocol change.
 */
export const CLI_USER_AGENT = `${cliPackageName}/${cliVersion}`;

export const cliClientHeaders: Readonly<Record<string, string>> = {
  'User-Agent': CLI_USER_AGENT,
  [CLIENT_VERSION_HEADER]: cliVersion,
  // Without it, the server starts new topics on the previous agent engine.
  [CLIENT_CAPABILITIES_HEADER]: 'go-v1',
};
