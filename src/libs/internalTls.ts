import { type InternalTls, openInternalTls } from '@lobechat/proto/tls';

import { internalRpcEnv } from '@/envs/internalRpc';

let opened: InternalTls | undefined;

/**
 * The certificate by which LobeHub's other services know this server, when the deployment has one
 * (`INTERNAL_TLS_DIR`). The first call throws when it cannot be used; that is at the start.
 */
export const internalTls = () => {
  const { INTERNAL_TLS_DIR: dir } = internalRpcEnv;
  if (!dir) return undefined;
  return (opened ??= openInternalTls(dir));
};
