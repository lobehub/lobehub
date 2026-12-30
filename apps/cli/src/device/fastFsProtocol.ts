/**
 * Negotiated RBEP v1 extension for 1-RTT compound filesystem operations:
 *
 *   Brain `ClientSession`                         Hand `ServerSession`
 *   Hello { extensions: ['lobehub.fs-ops-v1'] } → Welcome { extensions: ['lobehub.fs-ops-v1'] }
 *   StreamOpen(ExecStart { argv: [],
 *     extensions: { 'lobehub.fs-ops-v1': json } })
 *   [optional ExecInput.stdin + stdinEof]       → FastFsHost (zero child process spawn!)
 *   ExecOutput.stdout (raw bytes / diff)        ← local fs/promises op (1–3ms)
 *   ExecOutput.exited + Frame.extensions        ← metadata JSON + StreamClose(OK)
 *
 * Because `SessionCore` coalesces same-turn frames into one WebSocket binary
 * message on both ends, small reads/writes/edits complete in exactly 1.0 RTT
 * while large payloads stream transparently under native RBEP credit flow control.
 */
export const FAST_FS_EXTENSION = 'lobehub.fs-ops-v1';

export interface FastFsReadSliceOptions {
  detectBinary?: boolean;
  limit?: number;
  offset?: number;
  raw?: boolean;
}

export interface FastFsReadRequest {
  cwd?: string;
  maxBytes: number;
  op: 'read';
  path: string;
  slice?: FastFsReadSliceOptions;
}

export interface FastFsWriteRequest {
  append?: boolean;
  cwd?: string;
  expectedBytes: number;
  mkdir?: boolean;
  mode?: number;
  op: 'write';
  path: string;
}

export interface FastFsEditRequest {
  cwd?: string;
  displayPath?: string;
  dryRun?: boolean;
  maxBytes?: number;
  op: 'edit';
  path: string;
  replaceAll?: boolean;
}

export interface FastFsContextRequest {
  op: 'context';
  path?: string;
}

export type FastFsRequest =
  FastFsContextRequest | FastFsEditRequest | FastFsReadRequest | FastFsWriteRequest;

export interface FastFsEditStdinPayload {
  newString: string;
  oldString: string;
}

export interface FastFsReadResponseMeta {
  bytes: number;
  endLine?: number;
  kind: 'binary' | 'directory' | 'raw' | 'text';
  ok: true;
  op: 'read';
  resolvedPath: string;
  startLine?: number;
  totalEntries?: number;
  totalLines?: number;
  truncated?: boolean;
}

export interface FastFsWriteResponseMeta {
  appended: boolean;
  bytes: number;
  created: boolean;
  ok: true;
  op: 'write';
  resolvedPath: string;
}

export interface FastFsEditResponseMeta {
  dryRun: boolean;
  ok: true;
  op: 'edit';
  replacements: number;
  resolvedPath: string;
}

export interface FastFsContextResponseMeta {
  ok: true;
  op: 'context';
}

export interface FastFsErrorResponseMeta {
  code: string;
  message: string;
  ok: false;
}

export type FastFsResponseMeta =
  | FastFsContextResponseMeta
  | FastFsEditResponseMeta
  | FastFsErrorResponseMeta
  | FastFsReadResponseMeta
  | FastFsWriteResponseMeta;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const encodeFastFsJson = (value: unknown): Uint8Array =>
  encoder.encode(JSON.stringify(value));

export const decodeFastFsRequest = (bytes: Uint8Array): FastFsRequest | undefined => {
  try {
    const parsed = JSON.parse(decoder.decode(bytes)) as Partial<FastFsRequest>;
    if (!parsed || typeof parsed !== 'object') return undefined;
    switch (parsed.op) {
      case 'read': {
        if (typeof parsed.path !== 'string' || typeof parsed.maxBytes !== 'number')
          return undefined;
        return parsed as FastFsReadRequest;
      }
      case 'write': {
        if (typeof parsed.path !== 'string' || typeof parsed.expectedBytes !== 'number') {
          return undefined;
        }
        return parsed as FastFsWriteRequest;
      }
      case 'edit': {
        if (typeof parsed.path !== 'string') return undefined;
        return parsed as FastFsEditRequest;
      }
      case 'context': {
        return parsed as FastFsContextRequest;
      }
      default: {
        return undefined;
      }
    }
  } catch {
    return undefined;
  }
};

export const decodeFastFsResponse = (bytes: Uint8Array): FastFsResponseMeta | undefined => {
  try {
    const parsed = JSON.parse(decoder.decode(bytes)) as Partial<FastFsResponseMeta>;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.ok !== 'boolean') return undefined;
    return parsed as FastFsResponseMeta;
  } catch {
    return undefined;
  }
};
