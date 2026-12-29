import { type ClientSession, SessionClosed, StatusCode } from 'boxide';

import {
  decodeFastFsResponse,
  encodeFastFsJson,
  FAST_FS_EXTENSION,
  type FastFsContextRequest,
  type FastFsEditRequest,
  type FastFsEditResponseMeta,
  type FastFsEditStdinPayload,
  type FastFsReadRequest,
  type FastFsReadResponseMeta,
  type FastFsRequest,
  type FastFsResponseMeta,
  type FastFsWriteRequest,
  type FastFsWriteResponseMeta,
} from './fastFsProtocol';

/**
 * Returns `true` when the connected Hand RBEP server negotiated the
 * `lobehub.fs-ops-v1` 1-RTT compound filesystem extension.
 */
export const supportsFastFs = (client: ClientSession | undefined): boolean =>
  Boolean(
    client &&
    typeof client.extensions?.has === 'function' &&
    client.extensions.has(FAST_FS_EXTENSION),
  );

const formatFastFsError = (code: string, message: string, displayPath?: string): Error => {
  if (
    displayPath &&
    (code === 'EACCES' ||
      code === 'PERMISSION' ||
      message.includes('not a served root') ||
      message.includes('EACCES'))
  ) {
    return new Error(
      `Path "${displayPath}" is outside the remote device's served roots (${message}). Use \`lh device exec -- sh -c '...'\` for system paths outside served directories.`,
    );
  }
  return new Error(message || `Remote fast-fs error (${code})`);
};

/**
 * Maximum bytes written per RBEP `execInput` stdin frame when streaming
 * `lobehub.fs-ops-v1` writes/edits. Mirrors `fastFsHost`'s chunked stdout so
 * files up to `MAX_COPY_BYTES` (25 MiB) never exceed RBEP / bridge / relay
 * per-frame limits.
 */
export const FAST_FS_STDIN_CHUNK_BYTES = 512 * 1024;

interface InvokeFastFsResult {
  meta: FastFsResponseMeta;
  stdout: Buffer;
}

const invokeFastFs = (
  client: ClientSession,
  request: FastFsRequest,
  options: { displayPath?: string; stdin?: Uint8Array } = {},
): Promise<InvokeFastFsResult> =>
  new Promise((resolve, reject) => {
    const stdoutChunks: Buffer[] = [];
    let settled = false;
    let exitedSeen = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const complete = (
      extensionsPromise: Promise<Record<string, Uint8Array>>,
      fallbackReason?: { code: StatusCode; message: string },
    ) => {
      void extensionsPromise.then(
        (exts) => {
          if (settled) return;
          const rawMeta = exts[FAST_FS_EXTENSION];
          if (!rawMeta) {
            settled = true;
            const msg = fallbackReason?.message || 'Remote fast-fs stream closed without metadata.';
            if (fallbackReason && fallbackReason.code === StatusCode.UNAVAILABLE) {
              reject(new SessionClosed(msg));
            } else {
              reject(new Error(msg));
            }
            return;
          }
          const meta = decodeFastFsResponse(rawMeta);
          if (!meta) {
            settled = true;
            reject(new Error('Remote fast-fs returned malformed response metadata.'));
            return;
          }
          if (!meta.ok) {
            settled = true;
            reject(formatFastFsError(meta.code, meta.message, options.displayPath));
            return;
          }
          settled = true;
          resolve({ meta, stdout: Buffer.concat(stdoutChunks) });
        },
        (err) => fail(err instanceof Error ? err : new Error(String(err))),
      );
    };

    const handle = client.openExec(
      {
        argv: [],
        clearEnv: false,
        cwd: '',
        env: {},
        extensions: { [FAST_FS_EXTENSION]: encodeFastFsJson(request) },
        noStdin: options.stdin === undefined,
      },
      {
        onClose: (reason) => {
          if (settled) return;
          if (!exitedSeen && reason.code !== StatusCode.OK) {
            if (reason.code === StatusCode.UNAVAILABLE) {
              fail(new SessionClosed(reason.message || 'stream closed'));
              return;
            }
            fail(new Error(reason.message || `Remote fast-fs refused (${reason.code})`));
            return;
          }
          complete(handle.extensions, reason);
        },
        onOutput: (out) => {
          if (out.body.case === 'stdout') {
            stdoutChunks.push(Buffer.from(out.body.value));
          } else if (out.body.case === 'exited') {
            exitedSeen = true;
            complete(handle.extensions);
          }
        },
      },
    );

    if (options.stdin !== undefined) {
      const payload = options.stdin;
      void (async () => {
        try {
          for (let offset = 0; offset < payload.byteLength; offset += FAST_FS_STDIN_CHUNK_BYTES) {
            if (settled) return;
            const slice = payload.subarray(
              offset,
              Math.min(offset + FAST_FS_STDIN_CHUNK_BYTES, payload.byteLength),
            );
            await handle.sendStdin(slice);
          }
          if (!settled) {
            await handle.sendStdinEof();
          }
        } catch (err) {
          if (!settled && !(err instanceof SessionClosed)) {
            fail(err instanceof Error ? err : new Error(String(err)));
          }
        }
      })();
    }
  });

export const fastReadRemoteFile = async (
  client: ClientSession,
  request: Omit<FastFsReadRequest, 'op'>,
  displayPath?: string,
): Promise<{ meta: FastFsReadResponseMeta; stdout: Buffer }> => {
  const res = await invokeFastFs(client, { ...request, op: 'read' }, { displayPath });
  if (!res.meta.ok || res.meta.op !== 'read') {
    throw new Error('Unexpected fast-fs read response.');
  }
  return { meta: res.meta, stdout: res.stdout };
};

export const fastWriteRemoteFile = async (
  client: ClientSession,
  request: Omit<FastFsWriteRequest, 'expectedBytes' | 'op'>,
  data: Uint8Array,
  displayPath?: string,
): Promise<FastFsWriteResponseMeta> => {
  const res = await invokeFastFs(
    client,
    { ...request, expectedBytes: data.byteLength, op: 'write' },
    { displayPath, stdin: data },
  );
  if (!res.meta.ok || res.meta.op !== 'write') {
    throw new Error('Unexpected fast-fs write response.');
  }
  return res.meta;
};

export const fastEditRemoteFile = async (
  client: ClientSession,
  request: Omit<FastFsEditRequest, 'op'>,
  payload: FastFsEditStdinPayload,
  displayPath?: string,
): Promise<{ diff: string; meta: FastFsEditResponseMeta }> => {
  const stdin = encodeFastFsJson(payload);
  const res = await invokeFastFs(client, { ...request, op: 'edit' }, { displayPath, stdin });
  if (!res.meta.ok || res.meta.op !== 'edit') {
    throw new Error('Unexpected fast-fs edit response.');
  }
  return { diff: res.stdout.toString('utf8'), meta: res.meta };
};

export const fastReadRemoteContext = async <T>(
  client: ClientSession,
  request: Omit<FastFsContextRequest, 'op'>,
): Promise<T> => {
  const res = await invokeFastFs(client, { ...request, op: 'context' });
  if (!res.meta.ok || res.meta.op !== 'context') {
    throw new Error('Unexpected fast-fs context response.');
  }
  return JSON.parse(res.stdout.toString('utf8')) as T;
};
