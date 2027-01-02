import { hasGoEngine } from '@/helpers/topicHarness';

import { type ServerConfigStore } from './store';

export const featureFlagsSelectors = (s: ServerConfigStore) => s.featureFlags;

const EMPTY_PROVIDERS: string[] = [];

export const serverConfigSelectors = {
  agentIdentityProviders: (s: ServerConfigStore) =>
    s.serverConfig.agentIdentityProviders ?? EMPTY_PROVIDERS,
  disableEmailPassword: (s: ServerConfigStore) => s.serverConfig.disableEmailPassword || false,
  enableArtboard: (s: ServerConfigStore) => s.featureFlags.enableArtboard === true,
  enableBusinessFeatures: (s: ServerConfigStore) => s.serverConfig.enableBusinessFeatures || false,
  enableEmailVerification: (s: ServerConfigStore) =>
    s.serverConfig.enableEmailVerification || false,
  enableComposio: (s: ServerConfigStore) => s.serverConfig.enableComposio || false,
  /** Runtime flag `dashboard`: dashboards, widget previews and the builtin-dashboard tool. */
  enableChannels: (s: ServerConfigStore) => s.featureFlags.enableChannels === true,
  enableDashboard: (s: ServerConfigStore) => s.featureFlags.enableDashboard === true,
  enableGatewayMode: (s: ServerConfigStore) => s.serverConfig.enableGatewayMode || false,
  /** Whether this deployment has the API service in Go, which Labs then offers. */
  enableGoApi: (s: ServerConfigStore) => s.serverConfig.enableGoApi || false,
  /** Runtime flag `advanced_security`: the settings page for this computer's key. */
  enableAdvancedSecurity: (s: ServerConfigStore) => s.featureFlags.enableAdvancedSecurity === true,
  /** Runtime flag `large_document`: long-page virtualization and the single-writer room fallback. */
  enableLargeDocument: (s: ServerConfigStore) => s.featureFlags.enableLargeDocument === true,
  /** Runtime flag `lobe_pet`: LobePet download and binding guide on personal Agent Character Cards. */
  enableLobePet: (s: ServerConfigStore) => s.featureFlags.enableLobePet === true,
  /** Runtime flag `next_message_suggestion`: the predicted next message in the empty input. */
  enableNextMessageSuggestion: (s: ServerConfigStore) =>
    s.featureFlags.enableNextMessageSuggestion === true,
  enableTopicPreview: (s: ServerConfigStore) => s.featureFlags.enableTopicPreview === true,
  enableLobehubSkill: (s: ServerConfigStore) => s.serverConfig.enableLobehubSkill || false,
  enableMagicLink: (s: ServerConfigStore) => s.serverConfig.enableMagicLink || false,
  enableAgentKnowledgeSpace: (s: ServerConfigStore) =>
    s.featureFlags.enableAgentKnowledgeSpace === true,
  enableMarketTrustedClient: (s: ServerConfigStore) =>
    s.serverConfig.enableMarketTrustedClient || false,
  enableWorkspacePageCollab: (s: ServerConfigStore) =>
    s.serverConfig.enableWorkspacePageCollab || false,
  enableUploadFileToServer: (s: ServerConfigStore) => s.serverConfig.enableUploadFileToServer,
  enableMultimodalUnderstanding: (s: ServerConfigStore) =>
    s.serverConfig.enableMultimodalUnderstanding || false,
  enabledTelemetryChat: (s: ServerConfigStore) => s.serverConfig.telemetry.langfuse || false,
  hasGoEngine: (s: ServerConfigStore) => hasGoEngine(s.serverConfig),
  isMobile: (s: ServerConfigStore) => s.isMobile || false,
  oAuthSSOProviders: (s: ServerConfigStore) => s.serverConfig.oAuthSSOProviders,
  oidcIssuer: (s: ServerConfigStore) => s.serverConfig.oidcIssuer,
  sandbox: (s: ServerConfigStore) => s.serverConfig.sandbox ?? 'market',
  multimodalUnderstanding: (s: ServerConfigStore) => s.serverConfig.multimodalUnderstanding,
};
