/**
 * Parse Better-Auth SSO providers from environment variable
 * Supports comma-separated list (both English and Chinese commas)
 * @param providersEnv - Raw environment variable value (e.g., "google,github")
 * @returns Array of enabled provider names
 */
export const parseSSOProviders = (providersEnv?: string): string[] => {
  const providers = providersEnv?.trim();

  if (!providers) {
    return [];
  }

  return providers
    .split(/[,，]/)
    .map((p) => p.trim())
    .filter(Boolean);
};

/**
 * Resolve which SSO providers may be linked to an existing account without the provider
 * confirming the email address.
 *
 * Better Auth links a sign-in to the existing user with the same email only when the provider
 * reports that email as verified, unless the provider is listed here. Nothing is listed by
 * default; operators opt providers in through `AUTH_TRUSTED_SSO_PROVIDERS`, and only providers
 * that are also enabled in `AUTH_SSO_PROVIDERS` are kept.
 *
 * Both lists are mapped to the provider IDs Better Auth registers (aliases such as
 * `microsoft-entra-id` become `microsoft`), since Better Auth matches trusted providers by ID.
 *
 * @param enabledProviders - Providers parsed from `AUTH_SSO_PROVIDERS`
 * @param trustedProvidersEnv - Raw `AUTH_TRUSTED_SSO_PROVIDERS` value
 * @param resolveProviderId - Maps a configured name or alias to its provider ID
 */
export const resolveTrustedSSOProviders = (
  enabledProviders: string[],
  trustedProvidersEnv?: string,
  resolveProviderId: (provider: string) => string | undefined = (provider) => provider,
): string[] => {
  const toProviderIds = (providers: string[]) =>
    providers.map(resolveProviderId).filter((id): id is string => Boolean(id));

  const enabled = new Set(toProviderIds(enabledProviders));

  return [...new Set(toProviderIds(parseSSOProviders(trustedProvidersEnv)))].filter((id) =>
    enabled.has(id),
  );
};
