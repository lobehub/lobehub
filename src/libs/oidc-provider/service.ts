import { type Client, createGoClient, type DescService } from '@lobechat/proto/client';
import { TokenService } from '@lobechat/proto/oidc';

import { authEnv } from '@/envs/auth';

const targetAt = (baseUrl?: string) => {
  if (!baseUrl) return undefined;
  const token = authEnv.OIDC_SERVICE_TOKEN;
  if (!token) throw new Error('OIDC_SERVICE_TOKEN is required to use the OIDC service');
  return { baseUrl, token };
};

/**
 * The OIDC service written in Go (see `go/README.md`), when this deployment uses it. Without it,
 * the provider built into this server answers instead.
 */
export const oidcServiceTarget = () => targetAt(authEnv.OIDC_SERVICE_URL);

/** Where internal tokens and the keys for them come from. A deployment can use only this part. */
export const tokenServiceTarget = () =>
  targetAt(authEnv.OIDC_TOKEN_SERVICE_URL ?? authEnv.OIDC_SERVICE_URL);

const clients = new Map<string, Client<DescService>>();

/** A client for the internal API of the OIDC service, or `undefined` when it is not used. */
export const oidcServiceClient = <T extends DescService>(service: T): Client<T> | undefined => {
  const target =
    service.typeName === TokenService.typeName ? tokenServiceTarget() : oidcServiceTarget();
  if (!target) return undefined;
  const known = clients.get(service.typeName);
  if (known) return known as Client<T>;
  const client = createGoClient(service, target);
  clients.set(service.typeName, client as Client<DescService>);
  return client;
};
