import { createEnv } from '@t3-oss/env-core';
import { z } from 'zod';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace NodeJS {
    interface ProcessEnv {
      /**
       * The port where this server answers the ConnectRPC calls of LobeHub's other services, such as
       * 3313. Without it the server does not answer them at all. Do not expose it.
       */
      INTERNAL_RPC_PORT?: string;
      /**
       * Who may call, required with `INTERNAL_RPC_PORT`: `name=token` pairs separated by commas, such as `oidc=…`, with tokens of at
       * least 32 characters. To rotate a token, list the caller twice.
       */
      INTERNAL_RPC_TOKENS?: string;
      /**
       * The folder with `tls.crt`, `tls.key` and `ca.crt`, by which LobeHub's services know each
       * other. With it, this server answers the same calls on a port where callers show a
       * certificate, and shows its own to services whose address begins with `https://`.
       * `INTERNAL_RPC_PORT` and its tokens are then only for callers that do not have one yet.
       */
      INTERNAL_TLS_DIR?: string;
      /** The port for callers with a certificate, 8443 by default. */
      INTERNAL_TLS_PORT?: string;
    }
  }
}

/** A token is sent in a header, which holds nothing but visible ASCII. */
const PAIR = /^([\da-z]+(?:-[\da-z]+)*)=([!-+\--~]{32,})$/;

const callers = z.string().transform((value, context) => {
  const pairs = value.split(',').map((it) => PAIR.exec(it.trim()));
  if (pairs.every((it) => it !== null)) {
    const owners = new Map(pairs.map(([, name, token]) => [token, name]));
    if (pairs.every(([, name, token]) => owners.get(token) === name))
      return pairs.map(([, name, token]) => ({ name, token }));
  }
  // The value is secret, so the message does not repeat it.
  context.addIssue('needs name=token pairs, with a token of 32 characters or more for each name');
  return z.NEVER;
});

export const getInternalRpcEnv = () => {
  const dir = process.env.INTERNAL_TLS_DIR?.trim() || undefined;
  const tokens = process.env.INTERNAL_RPC_TOKENS;
  // With a certificate, nobody needs to have a token. Then their port stays closed.
  const port =
    dir && !tokens?.trim() ? undefined : process.env.INTERNAL_RPC_PORT?.trim() || undefined;

  return createEnv({
    runtimeEnv: {
      INTERNAL_RPC_PORT: port,
      // A deployment can have the credentials before it opens the port.
      INTERNAL_RPC_TOKENS: port ? (tokens ?? '') : undefined,
      INTERNAL_TLS_DIR: dir,
      INTERNAL_TLS_PORT: (dir && process.env.INTERNAL_TLS_PORT?.trim()) || undefined,
    },
    server: {
      INTERNAL_RPC_PORT: z.coerce.number().int().min(1).max(65_535).optional(),
      INTERNAL_RPC_TOKENS: callers.default([]),
      INTERNAL_TLS_DIR: z.string().optional(),
      INTERNAL_TLS_PORT: z.coerce.number().int().min(1).max(65_535).default(8443),
    },
  });
};

export const internalRpcEnv = getInternalRpcEnv();
