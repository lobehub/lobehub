/**
 * What a provisioning profile lets an app be signed for. The profile is signed, but the property list
 * in it is plain text.
 *
 * An app with an entitlement that its profile does not have is signed without complaint, and then
 * macOS does not open it. So a new one is only added once the profile has it.
 */
export const profileHasEntitlement = (profile, entitlement) => {
  const [, entitlements = ''] =
    profile.toString('latin1').match(/<key>Entitlements<\/key>\s*<dict>([\S\s]*?)<\/dict>/) ?? [];
  return entitlements.includes(`<key>${entitlement}</key>`);
};
