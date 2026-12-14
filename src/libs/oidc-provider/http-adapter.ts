import { type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

import debug from 'debug';
import urlJoin from 'url-join';

import { appEnv } from '@/envs/app';
import { OIDC_DISCOVERY_PATH } from '@/libs/oidc-provider/routes';
import { requestCookies } from '@/server/utils/requestScope';
import type { RouteRequest } from '@/server/utils/routeRequest';

import { setRequestIssuer } from './grantIssuer';
import { legacyOidcIssuerUrl, oidcIssuerOrigin } from './issuer';

const log = debug('lobe-oidc:http-adapter');

const methodsWithBody = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Convert Next.js request headers to standard Node.js HTTP header format
 */
export const convertHeadersToNodeHeaders = (nextHeaders: Headers): Record<string, string> => {
  const headers: Record<string, string> = {};
  nextHeaders.forEach((value, key) => {
    headers[key] = value;
  });
  return headers;
};

/**
 * oidc-provider runs with `proxy = true` and builds every endpoint URL (device
 * verification, discovery endpoints, ...) from the forwarded host. Behind a
 * rewrite such as lobehub.com → the Vercel deployment, that host is the
 * deployment's own domain, so the CLI was told to open `*.vercel.app`. Pin the
 * host to the issuer's origin (see `oidcIssuerOrigin`), which the issuer is built from.
 */
const pinHostToIssuer = (
  headers: Record<string, string>,
  origin: string = oidcIssuerOrigin(),
): Record<string, string> => {
  const issuer = new URL(origin);

  return {
    ...headers,
    'host': issuer.host,
    'x-forwarded-host': issuer.host,
    'x-forwarded-proto': issuer.protocol.replace(':', ''),
  };
};

/**
 * Create a Node.js HTTP request object for OIDC Provider
 * @param req Next.js request object
 */
const DISCOVERY_PROVIDER_PATH = '/.well-known/openid-configuration';

/**
 * The host a request was addressed to. The forwarded host wins: a proxy in front of the app
 * (the lobehub.com gateway) records the host the client asked for there.
 */
const requestedHost = (headers: Record<string, string>) =>
  (headers['x-forwarded-host'] || headers['host'])?.split(',')[0]?.trim().toLowerCase();

/**
 * Once the issuer has moved off APP_URL, discovery asked for on APP_URL's own host still
 * describes the old issuer there: RFC 8414 §3.3 requires a document's `issuer` to equal the
 * issuer its URL was derived from, and clients that discovered the old issuer keep validating
 * against it. Returns that old origin, or undefined when the request is not such a discovery.
 */
const legacyDiscoveryOrigin = (providerPath: string, headers: Record<string, string>) => {
  if (providerPath !== DISCOVERY_PROVIDER_PATH || !appEnv.APP_URL) return;

  const legacy = new URL(appEnv.APP_URL);
  if (legacy.origin === oidcIssuerOrigin()) return;

  return requestedHost(headers) === legacy.host.toLowerCase() ? legacy.origin : undefined;
};

export const createNodeRequest = async (req: RouteRequest): Promise<IncomingMessage> => {
  // Build URL object
  const url = new URL(req.url);

  // Compute path relative to prefix
  let providerPath = url.pathname;

  // Ensure path always starts with /
  if (!providerPath.startsWith('/')) {
    providerPath = '/' + providerPath;
  }

  // Discovery is the one route oidc-provider hardcodes, so it cannot be moved
  // under the `/oidc` prefix the way every other route is. The document lives
  // where clients look for it (`/oidc/.well-known/openid-configuration`, the
  // issuer plus the well-known suffix) and is translated back here.
  if (providerPath === OIDC_DISCOVERY_PATH) {
    providerPath = DISCOVERY_PROVIDER_PATH;
  }

  log('Creating Node.js request from Next.js request');
  log('Original path: %s, Provider path: %s', url.pathname, providerPath);

  const bodyStream =
    methodsWithBody.has(req.method) && req.body && req.headers.get('content-length') !== '0'
      ? Readable.from([Buffer.from(await req.arrayBuffer())])
      : Readable.from([]);

  /**
   * oidc-provider expects a readable Node request and parses supported body types itself.
   * Passing a pre-parsed `body` triggers its upstream parser warning and bypasses raw-body.
   */
  const headers = convertHeadersToNodeHeaders(req.headers);
  const legacyOrigin = legacyDiscoveryOrigin(providerPath, headers);

  const nodeRequest = Object.assign(bodyStream, {
    // Basic properties
    headers: pinHostToIssuer(headers, legacyOrigin),

    method: req.method,
    // Add extra properties expected by the Node.js server
    socket: {
      remoteAddress: req.headers.get('x-forwarded-for') || '127.0.0.1',
    },
    url: providerPath + url.search,
  });

  log('Node.js request created with method %s and path %s', nodeRequest.method, nodeRequest.url);
  // Cast back to IncomingMessage for the function's return signature
  const request = nodeRequest as unknown as IncomingMessage;
  if (legacyOrigin) setRequestIssuer(request, legacyOidcIssuerUrl());
  return request;
};

/**
 * Response collector interface for capturing OIDC Provider responses
 */
// A comma-joined Set-Cookie value is one cookie to a browser, so every cookie gets its own header.
export const toFetchHeaders = (headers: Record<string, string | string[]>): Headers => {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    for (const item of Array.isArray(value) ? value : [value]) result.append(name, String(item));
  }
  return result;
};

export interface ResponseCollector {
  nodeResponse: ServerResponse;
  readonly responseBody: string | Buffer;
  readonly responseHeaders: Record<string, string | string[]>;
  readonly responseStatus: number;
}

/**
 * Create a Node.js HTTP response object for OIDC Provider
 * @param resolvePromise Resolution function called when the response completes
 */
export const createNodeResponse = (resolvePromise: () => void): ResponseCollector => {
  log('Creating Node.js response collector');

  // Object to store response state
  const state = {
    responseBody: '' as string | Buffer,
    responseHeaders: {} as Record<string, string | string[]>,
    responseStatus: 200,
  };

  let promiseResolved = false;

  const nodeResponse: any = {
    end: (chunk?: string | Buffer) => {
      log('NodeResponse.end called');
      if (chunk) {
        log('NodeResponse.end chunk: %s', typeof chunk === 'string' ? chunk : '(Buffer)');
        // @ts-ignore
        state.responseBody += chunk;
      }

      const locationHeader = state.responseHeaders['location'];
      if (locationHeader && state.responseStatus === 200) {
        log('Location header detected with status 200, overriding to 302');
        state.responseStatus = 302;
      }

      if (!promiseResolved) {
        log('Resolving response promise');
        promiseResolved = true;
        resolvePromise();
      }
    },

    getHeader: (name: string) => {
      const lowerName = name.toLowerCase();
      return state.responseHeaders[lowerName];
    },

    getHeaderNames: () => {
      return Object.keys(state.responseHeaders);
    },

    getHeaders: () => {
      return state.responseHeaders;
    },

    headersSent: false,

    removeHeader: (name: string) => {
      const lowerName = name.toLowerCase();
      log('Removing header: %s', lowerName);
      delete state.responseHeaders[lowerName];
    },

    setHeader: (name: string, value: string | string[]) => {
      const lowerName = name.toLowerCase();
      log('Setting header: %s = %s', lowerName, value);
      state.responseHeaders[lowerName] = value;
    },

    get statusCode() {
      return state.responseStatus;
    },

    set statusCode(status: number) {
      state.responseStatus = status;
    },

    write: (chunk: string | Buffer) => {
      log('NodeResponse.write called with chunk');
      // @ts-ignore
      state.responseBody += chunk;
    },

    writeHead: (status: number, headers?: Record<string, string | string[]>) => {
      log('NodeResponse.writeHead called with status: %d', status);
      state.responseStatus = status;

      if (headers) {
        const lowerCaseHeaders = Object.entries(headers).reduce(
          (acc, [key, value]) => {
            acc[key.toLowerCase()] = value;
            return acc;
          },
          {} as Record<string, string | string[]>,
        );
        state.responseHeaders = { ...state.responseHeaders, ...lowerCaseHeaders };
      }

      (nodeResponse as any).headersSent = true;
    },
  } as unknown as ServerResponse;

  log('Node.js response collector created successfully');

  return {
    nodeResponse,
    get responseBody() {
      return state.responseBody;
    },
    get responseHeaders() {
      return state.responseHeaders;
    },
    get responseStatus() {
      return state.responseStatus;
    },
  };
};

/**
 * Create context (req, res) for calling provider.interactionDetails
 * @param uid Interaction ID
 */
export const createContextForInteractionDetails = async (
  uid: string,
): Promise<{ req: IncomingMessage; res: ServerResponse }> => {
  log('Creating context for interaction details for uid: %s', uid);
  const baseUrl = oidcIssuerOrigin();
  log('Using base URL: %s', baseUrl);

  // Extract hostname and protocol from baseUrl for headers
  const parsedUrl = new URL(baseUrl);
  const hostName = parsedUrl.host;
  const protocol = parsedUrl.protocol.replace(':', '');

  // 1. Get real cookies
  const cookieStore = requestCookies();
  const realCookies = Object.fromEntries(cookieStore);
  log('Real cookies found: %o', Object.keys(realCookies));

  // Specifically check for interaction session cookie
  const interactionCookieName = `_interaction_${uid}`;
  if (realCookies[interactionCookieName]) {
    log('Found interaction session cookie: %s', interactionCookieName);
  } else {
    log('Warning: Interaction session cookie not found: %s', interactionCookieName);
  }

  // 2. Build headers containing real cookies
  const headers = new Headers({
    'host': hostName,
    'x-forwarded-host': hostName,
    'x-forwarded-proto': protocol,
  });
  const cookieString = Object.entries(realCookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
  if (cookieString) {
    headers.set('cookie', cookieString);
    log('Setting cookie header');
  } else {
    log('No cookies found to set in header');
  }

  // 3. Create mock NextRequest
  // Note: IP, geo, ua and other fields here may be required by certain oidc-provider features.
  // If related issues arise, they may need to be extracted from real request headers (e.g., 'x-forwarded-for', 'user-agent')
  const interactionUrl = urlJoin(baseUrl, `/oauth/consent/${uid}`);
  log('Creating interaction URL: %s', interactionUrl);

  const mockNextRequest = {
    cookies: {
      // Simulate NextRequestCookies interface
      get: (name: string) => cookieStore.get(name),
      getAll: () => [...cookieStore].map(([name, value]) => ({ name, value })),
      has: (name: string) => cookieStore.has(name),
    },
    geo: {},
    headers,
    ip: '127.0.0.1',
    method: 'GET',
    nextUrl: new URL(interactionUrl),
    page: { name: undefined, params: undefined },
    ua: undefined,
    url: new URL(interactionUrl),
  } as unknown as RouteRequest;
  log('Mock NextRequest created for url: %s', mockNextRequest.url);

  // 4. Use createNodeRequest to create a mock Node.js IncomingMessage
  // pathPrefix is set to '/' because our URL is already in the path format expected by the Provider: /interaction/:uid
  const req: IncomingMessage = await createNodeRequest(mockNextRequest);
  // @ts-ignore - Attach parsed cookies to the mock Node.js request
  req.cookies = realCookies;
  log('Node.js IncomingMessage created, attached real cookies');

  // 5. Use createNodeResponse to create a mock Node.js ServerResponse
  let resolveFunc: () => void;
  new Promise<void>((resolve) => {
    resolveFunc = resolve;
  });

  const responseCollector: ResponseCollector = createNodeResponse(() => resolveFunc());
  const res: ServerResponse = responseCollector.nodeResponse;
  log('Node.js ServerResponse created');

  return { req, res };
};
