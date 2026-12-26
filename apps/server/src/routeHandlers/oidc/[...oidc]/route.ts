import { URL } from 'node:url';

import debug from 'debug';

import { authEnv } from '@/envs/auth';
import {
  createNodeRequest,
  createNodeResponse,
  toFetchHeaders,
} from '@/libs/oidc-provider/http-adapter';
import { oidcServiceTarget } from '@/libs/oidc-provider/service';
import { forwardToOidcService } from '@/server/services/oidc/forward';
import { getOIDCProvider } from '@/server/services/oidc/oidcProvider';
import type { RouteRequest } from '@/server/utils/routeRequest';

const log = debug('lobe-oidc:route'); // Create a debug instance with a namespace

const handler = async (req: RouteRequest) => {
  const requestUrl = new URL(req.url);
  log(`Received ${req.method.toUpperCase()} request: %s %s`, req.method, req.url);
  log('Path: %s, Pathname: %s', requestUrl.pathname, requestUrl.pathname);

  // Declare the response collector
  let responseCollector;

  try {
    if (!authEnv.ENABLE_OIDC) {
      log('OIDC is not enabled');
      return new Response('OIDC is not enabled', { status: 404 });
    }

    const service = oidcServiceTarget();
    if (service) return await forwardToOidcService(req, service);

    // Get the OIDC Provider instance
    const provider = await getOIDCProvider();

    log(`Calling provider.callback() for ${req.method}`); // Log the method
    await new Promise<void>((resolve, reject) => {
      // <-- Make promise callback async
      let middleware: any;
      try {
        log('Attempting to get middleware from provider.callback()');
        middleware = provider.callback();
        log('Successfully obtained middleware function.');
      } catch (syncError) {
        log('SYNC ERROR during provider.callback() call itself: %O', syncError);
        reject(syncError);
        return;
      }

      // Use helper method to create the response collector
      responseCollector = createNodeResponse(resolve);
      const nodeResponse = responseCollector.nodeResponse;

      // Use helper method to create the Node.js request object, now requires await
      createNodeRequest(req).then((nodeRequest) => {
        log('Calling the obtained middleware...');
        middleware(nodeRequest, nodeResponse, (error?: Error) => {
          log('Middleware callback function HAS BEEN EXECUTED.');
          if (error) {
            log('Middleware error reported via callback: %O', error);
            reject(error);
          } else {
            log(
              'Middleware completed successfully via callback (may be redundant if .end() was called).',
            );
            resolve();
          }
        });
        log('Middleware call initiated, waiting for its callback OR nodeResponse.end()...');
      }, reject);
    });

    log('Promise surrounding middleware call resolved.');

    // Access the final response status
    if (!responseCollector) {
      throw new Error('ResponseCollector was not initialized.');
    }

    const {
      responseStatus: finalStatus,
      responseBody: finalBody,
      responseHeaders: finalHeaders,
    } = responseCollector;

    log('Final Response Status: %d', finalStatus);
    log('Final Response Headers: %O', finalHeaders);

    return new Response(finalBody, {
      headers: toFetchHeaders(finalHeaders),
      status: finalStatus,
    });
  } catch (error) {
    // Surface the real stack to production logs. A debug `log()` only writes to the
    // `lobe-oidc:route` namespace, which is disabled in production, so 500s otherwise
    // land with no application-layer error signature (monitoring blind spot).
    console.error(`[OIDC Route] Error handling ${req.method} ${requestUrl.pathname}:`, error);
    return new Response(`Internal Server Error: ${(error as Error).message}`, { status: 500 });
  }
};

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const DELETE = handler;
export const PATCH = handler;
