import { describe, expect, it } from 'vitest';

import { profileHasEntitlement } from '../macProvisioningProfile.mjs';

const ASSOCIATED_DOMAINS = 'com.apple.developer.associated-domains';

const profile = (entitlements) =>
  Buffer.concat([
    Buffer.from([0x30, 0x80, 0xff]),
    Buffer.from(`<?xml version="1.0"?><plist version="1.0"><dict>
	<key>Name</key>
	<string>${ASSOCIATED_DOMAINS}</string>
	<key>Entitlements</key>
	<dict>
		<key>keychain-access-groups</key>
		<array><string>TEAM.*</string></array>
		${entitlements}
	</dict>
</dict></plist>`),
    Buffer.from([0xff, 0x00]),
  ]);

describe('profileHasEntitlement', () => {
  it('finds an entitlement of the profile', () => {
    const withDomains = profile(`<key>${ASSOCIATED_DOMAINS}</key><string>*</string>`);
    expect(profileHasEntitlement(withDomains, ASSOCIATED_DOMAINS)).toBe(true);
  });

  it('only looks at the entitlements', () => {
    expect(profileHasEntitlement(profile(''), ASSOCIATED_DOMAINS)).toBe(false);
    expect(profileHasEntitlement(Buffer.from('not a profile'), ASSOCIATED_DOMAINS)).toBe(false);
  });
});
