import type { CredType } from '@lobechat/types';

export const CredsApiName = {
  authorizeDeviceCredential: 'authorizeDeviceCredential',
  checkDeviceCredential: 'checkDeviceCredential',
  /**
   * Connect a Composio integration service via OAuth
   * Initiates Composio OAuth flow for third-party services like Gmail, Google Calendar, etc.
   */
  connectComposioService: 'connectComposioService',

  /**
   * Initiate OAuth connection flow
   * Returns authorization URL for user to click and authorize
   */
  initiateOAuthConnect: 'initiateOAuthConnect',

  /**
   * Inject credentials to sandbox environment
   * Only available when sandbox mode is enabled
   */
  injectCredsToSandbox: 'injectCredsToSandbox',

  /**
   * Ask the user to enter a credential's values in a secure form.
   * The values go straight to the credential store and never reach the model.
   */
  requestCredsInput: 'requestCredsInput',

  /**
   * In a run nobody can answer (IM bot, cron…), create a short-lived link to
   * the same secure form, for the agent to send to the person. Offered only
   * there (`unattendedOnly`); interactive runs show the form itself.
   */
  requestCredsInputLink: 'requestCredsInputLink',
} as const;

export type CredsApiNameType = (typeof CredsApiName)[keyof typeof CredsApiName];

export const LOBEHUB_OAUTH_PROVIDER_IDS = [
  'github',
  'linear',
  'microsoft',
  'notion',
  'twitter',
] as const;

export const LOBEHUB_OAUTH_PROVIDER_LIST = LOBEHUB_OAUTH_PROVIDER_IDS.join(', ');

export type LobehubOAuthProviderId = (typeof LOBEHUB_OAUTH_PROVIDER_IDS)[number];

// ==================== Tool Parameter Types ====================

export interface InitiateOAuthConnectParams {
  /**
   * The OAuth provider ID (e.g., 'linear', 'microsoft', 'notion', 'twitter')
   */
  provider: LobehubOAuthProviderId;
}

export interface InitiateOAuthConnectState {
  /**
   * The OAuth authorization URL for the user to click
   */
  authorizeUrl: string;
  /**
   * Authorization code (for tracking)
   */
  code?: string;
  /**
   * Expiration time in seconds
   */
  expiresIn?: number;
  /**
   * Provider display name
   */
  providerName: string;
}

export interface InjectCredsToSandboxParams {
  /**
   * The credential keys to inject
   */
  keys: string[];
}

export interface InjectCredsToSandboxState {
  /**
   * Environment variable names each injected key set (names only, never values)
   */
  envVarsByKey?: Record<string, string[]>;
  /**
   * Injected credential keys
   */
  injected: string[];
  /**
   * Keys that failed to inject (not found or not available)
   */
  missing: string[];
  /**
   * Whether injection was successful
   */
  success: boolean;
}

export interface RequestCredsInputParams {
  /**
   * Optional description for the credential
   */
  description?: string;
  /**
   * Names of the values the user fills in, e.g. environment variable names
   * (`OPENAI_API_KEY`) for kv-env or header names for kv-header
   */
  fieldNames: string[];
  /**
   * Unique key for the credential (used for reference)
   */
  key: string;
  /**
   * Display name for the credential
   */
  name: string;
  /**
   * The type of credential
   */
  type: 'kv-env' | 'kv-header';
}

/**
 * Plugin state of an approved `requestCredsInput` call. Carries the key only:
 * the values went from the form to the credential store directly.
 */
export interface RequestCredsInputState {
  key: string;
}

/** Same request as the in-app form; the values are entered on the linked page. */
export type RequestCredsInputLinkParams = RequestCredsInputParams;

/**
 * Plugin state of a `requestCredsInputLink` call: the link and when it
 * expires. Never carries a value: the person enters them on the page.
 */
export interface RequestCredsInputLinkState {
  /** Epoch ms after which the link no longer opens the form. */
  expiresAt: number;
  key: string;
  url: string;
}

/** The pending credential request a secure-form link opens. */
export interface CredsInputRequest extends RequestCredsInputParams {
  /** Agent whose run asked for the credential, when known. */
  agentId?: string;
  createdAt: number;
  expiresAt: number;
  /** Set once the person saved the credential through the link. */
  submittedAt?: number;
  /** User the run belongs to. A personal request can only be answered by them. */
  userId: string;
  /** Workspace whose credentials the run reads; `null` for personal credentials. */
  workspaceId: string | null;
}

// ==================== Composio Service Types ====================

export interface ConnectComposioServiceParams {
  /**
   * The Composio service identifier to connect (e.g., 'gmail', 'google-calendar')
   */
  service: string;
}

export interface ConnectComposioServiceState {
  /**
   * Whether the service is now connected
   */
  connected: boolean;
  /**
   * The service identifier
   */
  identifier: string;
  /**
   * OAuth redirect URL (only present when authorization is needed)
   */
  redirectUrl?: string;
  /**
   * The service display name
   */
  serviceName: string;
}

// ==================== Context Types ====================

export interface CredSummaryForContext {
  description?: string;
  key: string;
  name: string;
  type: CredType;
}
