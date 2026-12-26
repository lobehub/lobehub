import { createHash } from 'node:crypto';
import path from 'node:path';

import type {
  LiveSurface,
  LiveSurfaceRun,
  LiveSurfaceRunError,
  LiveSurfaceSandboxInput,
  LiveSurfaceSandboxSpec,
} from '@lobechat/types';
import type { A2uiOperation, A2uiSurfaceRecord } from '@lobehub/a2ui';
import type Ajv from 'ajv';

export const MAX_LIVE_SURFACE_DATA_BYTES = 64 * 1024;
export const DEFAULT_LIVE_SURFACE_TIMEOUT_MS = 30_000;
export const MIN_LIVE_SURFACE_TIMEOUT_MS = 1_000;
export const MAX_LIVE_SURFACE_TIMEOUT_MS = 120_000;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const canonicalizeJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeJson(item))).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const item = record[key];
    if (item === undefined) continue;
    entries.push(`${JSON.stringify(key)}:${canonicalizeJson(item)}`);
  }
  return `{${entries.join(',')}}`;
};

const sha256Hex = (input: string): string => createHash('sha256').update(input, 'utf8').digest('hex');

export const computeDataHash = (dataModel: Record<string, unknown>): string =>
  sha256Hex(canonicalizeJson(dataModel));

export const computeScriptHash = (files: Record<string, string>, command: readonly string[]): string =>
  sha256Hex(canonicalizeJson({ command, files }));

export const sanitizeRelativeScriptPath = (rawPath: string): string => {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    throw new Error(`Invalid script file path: "${rawPath}"`);
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    throw new Error(`Drive-prefixed script path is not allowed: "${rawPath}"`);
  }
  const normalized = path.posix.normalize(trimmed.replaceAll('\\', '/'));
  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.startsWith('/')
  ) {
    throw new Error(`Script path escapes workspace root: "${rawPath}"`);
  }
  return normalized;
};

const uniqueTrimmed = (values: readonly string[]): string[] => [
  ...new Set(values.map((item) => item.trim()).filter(Boolean)),
];

export const normalizeSandboxSpec = (input: LiveSurfaceSandboxInput): LiveSurfaceSandboxSpec => {
  if (!Array.isArray(input.command) || input.command.length === 0 || !input.command[0]?.trim()) {
    throw new Error('Sandbox command must be a non-empty argv array');
  }

  const normalizedFiles: Record<string, string> = {};
  for (const [rawFilePath, content] of Object.entries(input.files ?? {})) {
    const safePath = sanitizeRelativeScriptPath(rawFilePath);
    if (typeof content !== 'string') {
      throw new TypeError(`Script file "${safePath}" must have string content`);
    }
    normalizedFiles[safePath] = content;
  }

  const entryFile = sanitizeRelativeScriptPath(input.entryFile);
  if (!(entryFile in normalizedFiles)) {
    throw new Error(`Sandbox entryFile "${entryFile}" is missing from files`);
  }

  const command = input.command.map((arg) => String(arg));
  const rawTimeout = input.timeoutMs ?? DEFAULT_LIVE_SURFACE_TIMEOUT_MS;
  const timeoutMs = Math.min(
    MAX_LIVE_SURFACE_TIMEOUT_MS,
    Math.max(MIN_LIVE_SURFACE_TIMEOUT_MS, Math.trunc(rawTimeout)),
  );

  return {
    allowedNetworkDomains: uniqueTrimmed(input.allowedNetworkDomains ?? []),
    command,
    credentialKeys: uniqueTrimmed(input.credentialKeys ?? []),
    ...(input.deviceId ? { deviceId: input.deviceId } : {}),
    entryFile,
    files: normalizedFiles,
    runtime: input.runtime,
    scriptHash: computeScriptHash(normalizedFiles, command),
    timeoutMs,
  };
};

export const validateSkeletonOperations = (operations: unknown): A2uiOperation[] => {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new Error('LiveSurface operations must be a non-empty array');
  }

  const validated: A2uiOperation[] = [];
  for (const operation of operations) {
    if (!isPlainRecord(operation)) {
      throw new TypeError('Every LiveSurface operation must be an object');
    }
    if ('updateDataModel' in operation) {
      throw new Error(
        'LiveSurface skeleton operations must not include updateDataModel; data comes from sandbox runs',
      );
    }
    validated.push(operation);
  }
  return validated;
};

let ajvPromise: Promise<Ajv> | undefined;

const getAjv = () =>
  (ajvPromise ??= import('ajv').then(({ default: Ajv }) => new Ajv({ allErrors: true, strict: false })));

const loadValidateSurface = () =>
  import('@lobehub/a2ui/validate').then((mod) => mod.validateSurface);

export interface ValidateLiveSurfaceOutputParams {
  prevOkRun?: Pick<LiveSurfaceRun, 'dataHash' | 'dataSourceRunId' | 'id'> | null;
  rawBytes: Buffer | string;
  surface: Pick<LiveSurface, 'id' | 'operations' | 'outputSchema'>;
}

export type ValidateLiveSurfaceOutputResult =
  | {
      dataHash: string;
      dataModel?: Record<string, unknown>;
      dataSourceRunId?: string;
      fallback: string;
      ok: true;
      record: A2uiSurfaceRecord;
      unchanged: boolean;
    }
  | {
      error: LiveSurfaceRunError;
      ok: false;
    };

/**
 * Four-gate output validator shared across initial dry-run, manual refresh, and script repair:
 * 1. UTF-8 JSON plain object & ≤ 64 KB size limit
 * 2. AJV JSON Schema validation against immutable `surface.outputSchema`
 * 3. `@lobehub/a2ui/validate` `validateSurface` (bounds, https-only media/links, icons, fallback)
 * 4. Canonical SHA-256 `dataHash` dedup (`append-ref`: unchanged + O(1) `dataSourceRunId`)
 */
export const validateLiveSurfaceOutput = async ({
  prevOkRun,
  rawBytes,
  surface,
}: ValidateLiveSurfaceOutputParams): Promise<ValidateLiveSurfaceOutputResult> => {
  const buffer = typeof rawBytes === 'string' ? Buffer.from(rawBytes, 'utf8') : rawBytes;

  if (buffer.byteLength === 0) {
    return {
      error: { code: 'INVALID_OUTPUT', message: 'Sandbox script wrote an empty data.json output' },
      ok: false,
    };
  }
  if (buffer.byteLength > MAX_LIVE_SURFACE_DATA_BYTES) {
    return {
      error: {
        code: 'INVALID_OUTPUT',
        message: `Output data.json exceeds ${MAX_LIVE_SURFACE_DATA_BYTES} bytes (${buffer.byteLength} bytes)`,
      },
      ok: false,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(buffer.toString('utf8'));
  } catch (error) {
    return {
      error: {
        code: 'INVALID_OUTPUT',
        message: `Output data.json is not valid JSON: ${(error as Error).message}`,
      },
      ok: false,
    };
  }

  if (!isPlainRecord(parsed)) {
    return {
      error: {
        code: 'INVALID_OUTPUT',
        message: 'Output data.json must be a top-level JSON object',
      },
      ok: false,
    };
  }

  try {
    const ajv = await getAjv();
    const validateSchema = ajv.compile(surface.outputSchema);
    if (!validateSchema(parsed)) {
      const details = (validateSchema.errors ?? []).map(
        (err) => `${err.instancePath || '/'}: ${err.message ?? 'schema mismatch'}`,
      );
      return {
        error: {
          code: 'SCHEMA_INVALID',
          details,
          message: `Output data.json failed outputSchema validation (${details.length} error${details.length === 1 ? '' : 's'})`,
        },
        ok: false,
      };
    }
  } catch (error) {
    return {
      error: {
        code: 'SCHEMA_INVALID',
        message: `Invalid outputSchema definition: ${(error as Error).message}`,
      },
      ok: false,
    };
  }

  const validateSurface = await loadValidateSurface();
  const a2uiResult = validateSurface([
    ...surface.operations,
    {
      updateDataModel: { path: '/', surfaceId: surface.id, value: parsed },
      version: '1.0',
    },
  ]);
  if (a2uiResult.ok === false) {
    return {
      error: {
        code: 'A2UI_SAFETY_INVALID',
        details: a2uiResult.errors,
        message: `Merged A2UI surface failed safety/schema validation (${a2uiResult.errors.length} error${a2uiResult.errors.length === 1 ? '' : 's'})`,
      },
      ok: false,
    };
  }

  const dataHash = computeDataHash(parsed);
  if (prevOkRun?.dataHash && prevOkRun.dataHash === dataHash) {
    return {
      dataHash,
      dataSourceRunId: prevOkRun.dataSourceRunId ?? prevOkRun.id,
      fallback: a2uiResult.record.fallback,
      ok: true,
      record: a2uiResult.record,
      unchanged: true,
    };
  }

  return {
    dataHash,
    dataModel: parsed,
    fallback: a2uiResult.record.fallback,
    ok: true,
    record: a2uiResult.record,
    unchanged: false,
  };
};
