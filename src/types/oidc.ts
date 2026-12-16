import type { ProjectMemberRole } from '@lobechat/types';

import type { OIDCClientAccess } from '@/business/server/oidcClientAccess';

export interface OidcClientMetadata {
  clientName?: string;
  developerName?: string;
  isFirstParty: boolean;
  logo?: string;
  policyUri?: string;
}

export interface OidcInteractionDetailsResponse {
  acceptanceReview?: {
    allowed: boolean;
    kind: 'acceptance' | 'site';
    origin?: string;
    projectName?: string;
    reason?: 'noAccess' | 'unregistered' | 'wrongOrigin';
    role?: ProjectMemberRole | null;
    siteName?: string;
    title?: string;
  };
  /**
   * Whether the page may offer "Use another account". False for device-flow sign-ins, whose
   * authorization cannot be restarted after signing out.
   */
  canSwitchAccount: boolean;
  /** Whether the signed-in user may authorize this client; set on the consent prompt only. */
  clientAccess?: OIDCClientAccess;
  clientId: string;
  clientMetadata: OidcClientMetadata;
  prompt: 'consent' | 'login';
  redirectUri?: string;
  scopes: string[];
  /**
   * Set on the consent prompt when the user already confirmed signing in on the login page of
   * this same authorization, so a desktop app's consent need not ask a second time.
   */
  signInConfirmed?: boolean;
  uid: string;
}

export interface OidcInteractionErrorResponse {
  error: 'server_error' | 'session_invalid' | 'unsupported_interaction';
  promptName?: string;
}
