import { Scalar } from '@scalar/hono-api-reference';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { logger } from 'hono/logger';
import { prettyJSON } from 'hono/pretty-json';
import { z } from 'zod';

import { appEnv } from '@/envs/app';

import { errorInitFromException, getRequestId, renderApiError } from './common/errors';
import { routeDoc } from './common/openapi';
import { SCALAR_CUSTOM_CSS } from './docs-theme';
import { renderLlmsFull, renderLlmsIndex } from './llms';
// Import user authentication middleware (supports both OIDC and API Key authentication)
import { userAuthMiddleware } from './middleware/auth';
import { authChallenge, WWW_AUTHENTICATE_HEADER } from './middleware/auth-challenge';
import { idempotencyMiddleware, IDEMPOTENT_REPLAYED_HEADER } from './middleware/idempotency';
import { noStoreMiddleware } from './middleware/no-store';
import { openResponsesErrors } from './middleware/open-responses-errors';
import { RATE_LIMIT_HEADERS, rateLimit } from './middleware/rate-limit';
import { REQUEST_ID_HEADER, requestIdMiddleware } from './middleware/request-id';
import { anthropicErrors, openAIErrors } from './middleware/vendor-errors';
import { workspaceAuthMiddleware } from './middleware/workspace';
// Import routes
import routes from './routes';
import { buildSpecDocument } from './spec';
import { dateTimeSchema } from './types/common.type';

// Create Hono app instance
const app = new Hono().basePath('/api/v1');

// Global middleware
app.use('*', requestIdMiddleware);
app.use('*', noStoreMiddleware);
app.use(
  '*',
  cors({
    exposeHeaders: [
      REQUEST_ID_HEADER,
      WWW_AUTHENTICATE_HEADER,
      IDEMPOTENT_REPLAYED_HEADER,
      ...Object.values(RATE_LIMIT_HEADERS),
    ],
  }),
);
// Outermost after CORS: adds the Bearer challenge to whatever 401 the inner layers return.
app.use('*', authChallenge);
app.use('*', logger());
app.use('*', prettyJSON());
// OpenResponses routes answer errors in the protocol's own shape.
app.use('/responses', openResponsesErrors);
app.use('/responses/*', openResponsesErrors);
// The OpenAI / Anthropic compatible routes answer in their vendor's error shape.
app.use('/openai/*', openAIErrors);
app.use('/anthropic/*', anthropicErrors);
app.use('*', userAuthMiddleware); // User authentication middleware
app.use('*', workspaceAuthMiddleware);
// Per-API-key limit (after auth, which identifies the key), then
// `Idempotency-Key` replay — a replayed response still counts as a request.
app.use('*', rateLimit());
app.use('*', idempotencyMiddleware);

// Error handling middleware
app.onError((error: Error, c) => {
  console.error(`Hono Error [${getRequestId(c)}]:`, error);
  // Middleware-thrown HTTPExceptions (e.g. auth 401) must keep their status
  // and catalogue code instead of being flattened to 500, in the same
  // `ApiError` envelope BaseController.handleError produces.
  if (error instanceof HTTPException) return renderApiError(c, errorInitFromException(error));
  return renderApiError(c, { message: error.message || 'Internal Server Error', status: 500 });
});

// Health check endpoint
const HealthSchema = z
  .object({
    service: z.string(),
    status: z.literal('ok'),
    timestamp: dateTimeSchema,
  })
  .strict();

app.get(
  '/health',
  routeDoc({
    data: HealthSchema,
    envelope: false,
    operationId: 'health.check',
    public: true,
    summary: 'Health check',
    tags: ['health'],
  }),
  (c) => {
    return c.json({
      service: 'lobe-chat-api',
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  },
);

// API documentation (public, like the API spec itself).
// The spec is rebuilt from the live routes on first request and cached, so it
// can never lag behind the deployed code; `openapi.yml` at the package root is
// the versioned artifact of the same document for SDK generation and diffing.
let specCache: Awaited<ReturnType<typeof buildSpecDocument>> | null = null;
const loadSpec = async () => (specCache ??= await buildSpecDocument(app));
app.get('/openapi.json', async (c) => c.json(await loadSpec()));

// Rendered once per kind. Links use APP_URL, not the request: behind a reverse proxy a self-hosted
// standalone server sees its bind address (`0.0.0.0:<PORT>`) in `request.url`.
const llmsCache = new Map<'full' | 'index', string>();
const serveLlms = (kind: 'full' | 'index') => async (c: Context) => {
  let text = llmsCache.get(kind);
  if (!text) {
    const spec = await loadSpec();
    text = (kind === 'full' ? renderLlmsFull : renderLlmsIndex)(
      spec,
      new URL(appEnv.APP_URL!).origin,
    );
    llmsCache.set(kind, text);
  }
  return c.text(text);
};
app.get('/llms.txt', serveLlms('index'));
app.get('/llms-full.txt', serveLlms('full'));
// Scalar ships built-in UI translations for these locales.
const SCALAR_BUILTIN_LOCALES = ['ar', 'de', 'en', 'es', 'fr', 'ru', 'zh-CN'] as const;
type ScalarLocale = (typeof SCALAR_BUILTIN_LOCALES)[number];

/**
 * Resolve the docs UI locale with the same priority the main app uses:
 * `?hl=` query > `LOBE_LOCALE` cookie > `Accept-Language` header.
 * Returns undefined for English (Scalar's default) or unsupported locales.
 */
const resolveDocsLocale = (c: Context): ScalarLocale | undefined => {
  const sources = [
    c.req.query('hl'),
    getCookie(c, 'LOBE_LOCALE'),
    c.req.header('Accept-Language'),
  ].filter(Boolean) as string[];

  for (const source of sources) {
    for (const candidate of source.split(',')) {
      const tag = candidate.split(';')[0].trim();
      if (!tag || tag === 'auto') continue;
      if (tag.toLowerCase().startsWith('zh')) return 'zh-CN';
      const match = SCALAR_BUILTIN_LOCALES.find(
        (locale) => locale === tag || locale === tag.split('-')[0].toLowerCase(),
      );
      if (match) return match === 'en' ? undefined : match;
    }
  }
  return undefined;
};

app.get('/docs', (c, next) => {
  const locale = resolveDocsLocale(c);
  return Scalar({
    customCss: SCALAR_CUSTOM_CSS,
    favicon: '/favicon.ico',
    ...(locale ? { localization: { locale } } : {}),
    pageTitle: 'LobeHub API',
    // 'none' keeps the runtime bundle from injecting its own theme stylesheet
    // after our customCss, which would override every variable we set.
    theme: 'none',
    url: '/api/v1/openapi.json',
  })(c, next);
});

// Register routes
Object.entries(routes).forEach(([key, value]) => app.route(`/${key}`, value));

export { app as honoApp };
