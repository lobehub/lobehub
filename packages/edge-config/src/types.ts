import type { BusinessEdgeConfigData } from '@lobechat/business-config/server';

/**
 * Localizable fields for a single Billboard item.
 * cover / linkUrl / order / time window are not translated.
 */
export interface BillboardItemLocaleFields {
  description?: string;
  linkLabel?: string;
  title?: string;
}

/**
 * Billboard carousel item (a single content entry for the operations card in the bottom-left of the Home sidebar)
 */
export interface BillboardItem {
  /**
   * In-app action enum configured on the platform. When set to a value the app
   * recognizes, the CTA runs the corresponding in-app logic instead of opening
   * `linkUrl`. Allowed values (defined app-side in `src/features/Billboard/actions.ts`):
   * `openChangelog` (open the changelog modal), `openFeedback` (open the feedback modal),
   * `resetOnboarding` (reset onboarding and re-enter the flow; only resolved
   * on official cloud — desktop must be synced to official cloud, web must be
   * served from the official origin — otherwise the CTA falls back to `linkUrl`).
   * Unrecognized values are ignored by the client and fall back to `linkUrl`.
   */
  action?: string | null;
  cover?: string | null;
  description: string;
  /**
   * Override copy per locale. Falls back to the default fields (title / description / linkLabel) when missing.
   * Keys use LobeHub locale codes (e.g. `zh-CN`, `en-US`, `ja-JP`).
   */
  i18n?: Record<string, BillboardItemLocaleFields>;
  id: number;
  linkLabel?: string | null;
  linkUrl?: string | null;
  title: string;
}

/**
 * Localizable fields at the Billboard level (currently only title).
 */
export interface BillboardLocaleFields {
  title?: string;
}

/**
 * Billboard set (a group of items displayed as a carousel on the frontend).
 * In the Sprint-style model, each env has at most 1 set;
 * actual display is also constrained by the startAt / endAt time window.
 */
export interface BillboardSet {
  /** ISO timestamp — end of the display time window; LobeHub stops showing after this time */
  endAt: string;
  /**
   * Override billboard-level copy per locale (currently only title, used for the ? menu).
   */
  i18n?: Record<string, BillboardLocaleFields>;
  id: number;
  items: BillboardItem[];
  /** Unique identifier */
  slug: string;
  /** ISO timestamp — start of the display time window; LobeHub does not show before this time */
  startAt: string;
  /** Used for display in the ? menu */
  title: string;
}

/**
 * Pure Billboard content stored in Edge Config. In Sprint-style, each env has exactly 1 entry or null.
 */
export type BillboardSnapshot = BillboardSet | null;

/**
 * Addresses that connectors identify LobeHub with to external authorization
 * servers, in place of the ones at `APP_URL`. Every address is public HTTPS.
 *
 * NOTICE: set `enabled` to `false` to go back, and keep the item: connectors
 * that started with these addresses keep using them, and are only recognized
 * by what is stored here.
 */
export interface ConnectorOAuthIdentityConfig {
  /**
   * The callback page of this deployment, `<origin>/oauth/connector/callback`,
   * where `redirectUri` passes the browser on to with its query unchanged.
   */
  callbackUrl: string;
  /**
   * Serves the Client ID Metadata Document: its `client_id` is this URL, and its
   * `redirect_uris` has `redirectUri`.
   */
  clientMetadataUrl: string;
  /** Whether connectors created from now on use these addresses. */
  enabled: boolean;
  redirectUri: string;
}

/**
 * The issuer that new OAuth apps use in place of `<APP_URL>/oidc`: their owners
 * are shown it, and the OIDC service refuses them at the other one. Apps created
 * before `since` can use either, and are still shown `<APP_URL>/oidc`. Set `since`
 * to the current time whenever this is switched on again: the apps created while
 * it was off were shown the old one.
 */
export interface OAuthAppIssuerConfig {
  enabled: boolean;
  /** Its endpoints are at the paths of `/oidc` without that prefix, such as `<issuer>/token`. */
  issuer: string;
  /** ISO timestamp */
  since: string;
}

/**
 * EdgeConfig complete configuration type
 */
export interface EdgeConfigData extends BusinessEdgeConfigData {
  /**
   * Assistant blacklist
   */
  assistant_blacklist?: string[];
  /**
   * Assistant whitelist
   */
  assistant_whitelist?: string[];

  /**
   * Billboard snapshot. Each deployment reads the `billboards` key from its own store —
   * dev deployments point to the dev store, prod deployments point to the prod store, transparent to the LobeHub side.
   */
  billboards?: BillboardSnapshot;

  /**
   * The OAuth identity of new connectors; without it they use the one at `APP_URL`.
   */
  connector_oauth_identity?: ConnectorOAuthIdentityConfig | null;

  /**
   * The issuer shown to owners of new OAuth apps; without it they see the one at `APP_URL`.
   */
  oauth_app_issuer?: OAuthAppIssuerConfig | null;
}

export type EdgeConfigKeys = keyof EdgeConfigData;
