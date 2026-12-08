import { createEnv } from '@t3-oss/env-core';
import { z } from 'zod';

const isInVercel = process.env.VERCEL === '1';

// Vercel URL fallback order (by stability):
// 1. VERCEL_PROJECT_PRODUCTION_URL - project level, most stable
// 2. VERCEL_URL - deployment level, changes every deployment
// 3. VERCEL_BRANCH_URL - branch level, stable across deployments on same branch
const getVercelUrl = () => {
  if (process.env.VERCEL_ENV === 'production' && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return `https://${process.env.VERCEL_BRANCH_URL}`;
};

const APP_URL =
  process.env.APP_URL ||
  (isInVercel
    ? getVercelUrl()
    : process.env.NODE_ENV === 'development'
      ? `http://localhost:${process.env.PORT || 3010}`
      : `http://localhost:${process.env.PORT || 3210}`);

// INTERNAL_APP_URL is used for server-to-server calls to bypass CDN/proxy
// Falls back to APP_URL if not set
const INTERNAL_APP_URL = process.env.INTERNAL_APP_URL || APP_URL;

// Compose forwards an unset `${VAR:-}` as `''`; blank means not configured.
const blankToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const ASSISTANT_INDEX_URL = 'https://registry.npmmirror.com/@lobehub/agents-index/v1/files/public';

const PLUGINS_INDEX_URL = 'https://registry.npmmirror.com/@lobehub/plugins-index/v1/files/public';

export const getAppConfig = () => {
  return createEnv({
    clientPrefix: 'NEXT_PUBLIC_',
    client: {
      NEXT_PUBLIC_ENABLE_SENTRY: z.boolean(),
    },
    server: {
      AGENTS_INDEX_URL: z.string().url(),

      DEFAULT_AGENT_CONFIG: z.string(),
      SYSTEM_AGENT: z.string().optional(),

      PLUGINS_INDEX_URL: z.string().url(),
      PLUGIN_SETTINGS: z.string().optional(),

      APP_URL: z.string(),
      INTERNAL_APP_URL: z.string().optional(),
      /**
       * Public origin of the pages people share: a person's card (`/u/:handle`) and an Agent's
       * share page (`/a/:slug`), e.g. `https://lobot.im`. Published to clients as `shareOrigin`;
       * unset, they build those links on the app's own origin.
       */
      SHARE_PUBLIC_URL: z.preprocess(
        blankToUndefined,
        z
          // `abort` skips the refine on unparseable input.
          .url({ abort: true, protocol: /^https?$/ })
          .refine((value) => {
            const { password, pathname, username } = new URL(value);
            return !username && !password && /^\/*$/.test(pathname) && !/[?#]/.test(value);
          }, 'Expected an http(s) origin without credentials, path, query or fragment')
          .transform((value) => value.replace(/\/+$/, ''))
          .optional(),
      ),
      VIDEO_GENERATION_PREFER_WEBHOOK: z.boolean().optional(),
      WEBHOOK_PROXY_URL: z.string().url().optional(),
      VERCEL_EDGE_CONFIG: z.string().optional(),
      MIDDLEWARE_REWRITE_THROUGH_LOCAL: z.boolean().optional(),

      CDN_USE_GLOBAL: z.boolean().optional(),
      CUSTOM_FONT_FAMILY: z.string().optional(),
      CUSTOM_FONT_URL: z.string().optional(),

      SSRF_ALLOW_PRIVATE_IP_ADDRESS: z.boolean().optional(),
      SSRF_ALLOW_IP_ADDRESS_LIST: z.string().optional(),

      MARKET_BASE_URL: z.string().optional(),
      /**
       * Server-to-server Market endpoint, e.g. a private network address the
       * browser cannot reach. Only server-side API requests use it; sign-in and
       * URLs returned to clients keep MARKET_BASE_URL. Falls back to MARKET_BASE_URL.
       */
      MARKET_INTERNAL_URL: z.string().url().optional(),
      MARKET_SKILL_INSTALL_BASE_URL: z.string().url().optional(),
      /**
       * Trusted Client Secret for Market API authentication
       * 64-character hex string (32 bytes) shared with Market server
       * Used to encrypt user payload for trusted client authentication
       * Generate with: openssl rand -hex 32
       */
      MARKET_TRUSTED_CLIENT_SECRET: z.string().length(83).optional(),
      /**
       * Trusted Client ID for Market API authentication
       * Must be registered in Market's TRUSTED_CLIENT_IDS whitelist
       * e.g., "lobechat-com", "lobehub-desktop"
       */
      MARKET_TRUSTED_CLIENT_ID: z.string().optional(),

      AGENT_GATEWAY_SERVICE_TOKEN: z.string().optional(),
      ENABLE_AGENT_GATEWAY: z.boolean().optional(),
      /**
       * Realtime page collaboration through the gateway's document rooms
       * (LobeHub Cloud only; the self-hosted gateway has no rooms). Off: pages
       * save over HTTP and the page agent writes back to the stored row.
       */
      ENABLE_PAGE_COLLAB: z.boolean().optional(),
      ENABLE_WORKSPACE_PAGE_COLLAB: z.boolean().optional(),
      /**
       * Server-to-server Agent Gateway endpoint, e.g. a Docker Compose service
       * name the browser cannot resolve. Falls back to AGENT_GATEWAY_URL.
       */
      AGENT_GATEWAY_INTERNAL_URL: z.string().url().optional(),
      AGENT_GATEWAY_URL: z.string().url().optional(),
      /**
       * Which Agent Gateway wire protocol this deployment's gateway can serve.
       *
       * `2` means it exposes the per-user multiplexed socket (`GET /v2/ws`);
       * `1` means only the per-operation socket (`GET /ws`). Unset is resolved
       * from the build: business builds ship against the v2 gateway, every
       * other deployment gets 1, which is what `lobehub/lobehub-gateway`
       * serves. Set it explicitly when that guess is wrong — a client that
       * dials `/v2/ws` on a gateway without it has no stream until it has
       * burned its fallback budget on 404s.
       */
      AGENT_GATEWAY_PROTOCOL: z.coerce.number().int().min(1).max(2).optional(),
      /**
       * Enable Queue-based Agent Runtime
       * When true, use QStash for async agent execution (production)
       * When false, execute agent steps synchronously in current process (development)
       * @default false
       */
      enableQueueAgentRuntime: z.boolean().optional(),
      TELEMETRY_DISABLED: z.boolean().optional(),
    },
    runtimeEnv: {
      // Sentry
      NEXT_PUBLIC_ENABLE_SENTRY: !!process.env.NEXT_PUBLIC_SENTRY_DSN,

      AGENTS_INDEX_URL: !!process.env.AGENTS_INDEX_URL
        ? process.env.AGENTS_INDEX_URL
        : ASSISTANT_INDEX_URL,

      DEFAULT_AGENT_CONFIG: process.env.DEFAULT_AGENT_CONFIG || '',
      SYSTEM_AGENT: process.env.SYSTEM_AGENT,

      PLUGINS_INDEX_URL: !!process.env.PLUGINS_INDEX_URL
        ? process.env.PLUGINS_INDEX_URL
        : PLUGINS_INDEX_URL,

      PLUGIN_SETTINGS: process.env.PLUGIN_SETTINGS,

      VERCEL_EDGE_CONFIG: process.env.VERCEL_EDGE_CONFIG,

      APP_URL,
      INTERNAL_APP_URL,
      SHARE_PUBLIC_URL: process.env.SHARE_PUBLIC_URL,
      VIDEO_GENERATION_PREFER_WEBHOOK: process.env.VIDEO_GENERATION_PREFER_WEBHOOK === '1',
      WEBHOOK_PROXY_URL: process.env.WEBHOOK_PROXY_URL,
      MIDDLEWARE_REWRITE_THROUGH_LOCAL: process.env.MIDDLEWARE_REWRITE_THROUGH_LOCAL === '1',

      CUSTOM_FONT_FAMILY: process.env.CUSTOM_FONT_FAMILY,
      CUSTOM_FONT_URL: process.env.CUSTOM_FONT_URL,
      CDN_USE_GLOBAL: process.env.CDN_USE_GLOBAL === '1',

      SSRF_ALLOW_PRIVATE_IP_ADDRESS: process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS === '1',
      SSRF_ALLOW_IP_ADDRESS_LIST: process.env.SSRF_ALLOW_IP_ADDRESS_LIST,
      MARKET_BASE_URL: process.env.MARKET_BASE_URL,
      MARKET_INTERNAL_URL: process.env.MARKET_INTERNAL_URL?.trim() || undefined,
      MARKET_SKILL_INSTALL_BASE_URL: process.env.MARKET_SKILL_INSTALL_BASE_URL || undefined,

      MARKET_TRUSTED_CLIENT_SECRET: process.env.MARKET_TRUSTED_CLIENT_SECRET,
      MARKET_TRUSTED_CLIENT_ID: process.env.MARKET_TRUSTED_CLIENT_ID,

      AGENT_GATEWAY_SERVICE_TOKEN: process.env.AGENT_GATEWAY_SERVICE_TOKEN,
      ENABLE_AGENT_GATEWAY: process.env.ENABLE_AGENT_GATEWAY === '1',
      ENABLE_PAGE_COLLAB: process.env.ENABLE_PAGE_COLLAB === '1',
      ENABLE_WORKSPACE_PAGE_COLLAB: process.env.ENABLE_WORKSPACE_PAGE_COLLAB === '1',
      AGENT_GATEWAY_URL: process.env.AGENT_GATEWAY_URL,
      AGENT_GATEWAY_PROTOCOL: process.env.AGENT_GATEWAY_PROTOCOL || undefined,
      AGENT_GATEWAY_INTERNAL_URL: process.env.AGENT_GATEWAY_INTERNAL_URL || undefined,
      enableQueueAgentRuntime: process.env.AGENT_RUNTIME_MODE === 'queue',
      TELEMETRY_DISABLED: process.env.TELEMETRY_DISABLED === '1',
    },
  });
};

export const appEnv = getAppConfig();
