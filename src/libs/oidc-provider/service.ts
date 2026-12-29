import { type Client, createGoClient, type DescService } from '@lobechat/proto/client';
import type { InternalTls } from '@lobechat/proto/tls';

import { authEnv } from '@/envs/auth';
import { internalTls } from '@/libs/internalTls';

/** Where the OIDC service is, and how it knows this server. */
export type OidcServiceTarget =
  | { baseUrl: string; tls: InternalTls; token?: never }
  | { baseUrl: string; tls?: never; token: string };

/**
 * The OIDC service written in Go (see `go/README.md`), when this deployment uses it. Without it,
 * the provider built into this server answers instead.
 */
export const oidcServiceTarget = (): OidcServiceTarget | undefined => {
  const { OIDC_SERVICE_TOKEN: token, OIDC_SERVICE_URL: baseUrl } = authEnv;
  if (!baseUrl) return undefined;
  // The address decides which way is used, and nothing falls back to the other.
  const tls = new URL(baseUrl).protocol === 'https:' ? internalTls() : undefined;
  if (tls) return { baseUrl, tls };
  if (!token) throw new Error('OIDC_SERVICE_TOKEN is required when OIDC_SERVICE_URL is set');
  return { baseUrl, token };
};

const clients = new Map<string, Client<DescService>>();

/** A client for the internal API of the OIDC service, or `undefined` when it is not used. */
export const oidcServiceClient = <T extends DescService>(service: T): Client<T> | undefined => {
  const target = oidcServiceTarget();
  if (!target) return undefined;
  const known = clients.get(service.typeName);
  if (known) return known as Client<T>;
  const client = createGoClient(service, target);
  clients.set(service.typeName, client as Client<DescService>);
  return client;
};
