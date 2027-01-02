import { type Client, createWebClient } from '@lobechat/proto/web';

import { getLambdaHeaders, lambdaFetch } from '../client/lambda';
import type { CallOptions } from './calls';
import { toTRPCClientError } from './error';
import { GO_API_PREFIX } from './methods';

type Service = Parameters<typeof createWebClient>[0];

/**
 * A client for a service that only exists in Go. The choice in Labs is not about those: there is
 * nothing else to ask. Offer what needs them only when the server has the API service
 * (`serverConfigSelectors.enableGoApi`).
 *
 * Errors are those of tRPC, which the rest of the app knows how to show.
 */
export const createGoApiClient = <T extends Service>(service: T) => {
  const client = createWebClient(service, { baseUrl: GO_API_PREFIX, fetch: lambdaFetch });

  return async <Result>(
    run: (client: Client<T>, options: CallOptions) => Promise<Result>,
  ): Promise<Result> => {
    const headers = await getLambdaHeaders();
    try {
      return await run(client, { headers });
    } catch (error) {
      throw toTRPCClientError(error, service.typeName);
    }
  };
};
