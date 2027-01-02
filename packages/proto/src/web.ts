import type { DescService } from '@bufbuild/protobuf';
import { type Client, createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';

export type { Client } from '@connectrpc/connect';
export { Code, ConnectError } from '@connectrpc/connect';

/** A client for a browser. `baseUrl` may be a path of this origin. */
export const createWebClient = <T extends DescService>(
  service: T,
  options: { baseUrl: string; fetch?: typeof globalThis.fetch },
): Client<T> => createClient(service, createConnectTransport(options));
