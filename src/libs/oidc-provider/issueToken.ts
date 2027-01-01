import { ACCEPTANCE_EXTENSION_CLIENT_ID, ACCEPTANCE_REVIEW_SCOPE } from '@lobechat/const';
import { Code, ConnectError } from '@lobechat/proto/client';
import { TokenService } from '@lobechat/proto/oidc';
import {
  DEVICE_EXEC_JWT_PURPOSE,
  DEVICE_STREAM_JWT_PURPOSE,
  MANAGED_DEVICE_JWT_PURPOSE,
  TUNNEL_ACCESS_JWT_PURPOSE,
  WORKSPACE_DEVICE_CONNECT_JWT_PURPOSE,
} from '@lobechat/types';
import { SignJWT } from 'jose';

import { oidcServiceClient } from './service';
import { getSigningKey } from './tokenKeys';

interface TokenType {
  audience?: string;
  /** Claims with the same value in every token. */
  claims?: Record<string, string>;
  /** Whether every token has a `jti`. */
  id?: boolean;
  issuer?: string;
  purpose?: string;
  /** The `typ` of the header. */
  typ?: string;
}

/**
 * The tokens that LobeHub's services show each other, by the name they are registered with in the
 * OIDC service (`go/pkg/oidc/tokens/types.go`), which also knows the claims and the longest lifetime
 * of each. A test compares the two.
 */
export const TOKEN_TYPES = {
  'acceptance-review': {
    claims: { client_id: ACCEPTANCE_EXTENSION_CLIENT_ID, scope: ACCEPTANCE_REVIEW_SCOPE },
    id: true,
    typ: 'at+jwt',
  },
  'cli-sandbox': { purpose: 'cli-sandbox' },
  'device-exec': { id: true, purpose: DEVICE_EXEC_JWT_PURPOSE },
  'device-stream': { id: true, purpose: DEVICE_STREAM_JWT_PURPOSE },
  'hetero-operation': {
    audience: 'urn:lobehub:hetero-operation',
    id: true,
    issuer: 'urn:lobehub:internal',
    purpose: 'hetero-operation',
  },
  'lobe-internal-call': { purpose: 'lobe-internal-call' },
  // Tickets for the gateway of Agent Runtime, each good for one use (`go/pkg/verify/loop.go`).
  'agent-runtime-browser': {
    audience: 'urn:lobehub:agent-runtime:gateway',
    id: true,
    issuer: 'urn:lobehub:internal',
    purpose: 'agent-runtime-browser',
  },
  'agent-runtime-device': {
    audience: 'urn:lobehub:agent-runtime:device',
    id: true,
    issuer: 'urn:lobehub:internal',
    purpose: 'agent-runtime-device',
  },
  'agent-runtime-file-version': {
    audience: 'urn:lobehub:agent-runtime:file-version',
    id: true,
    issuer: 'urn:lobehub:internal',
    purpose: 'agent-runtime-file-version',
  },
  'agent-runtime-terminal': {
    audience: 'urn:lobehub:agent-runtime:terminal',
    id: true,
    issuer: 'urn:lobehub:internal',
    purpose: 'agent-runtime-terminal',
  },
  'agent-runtime-terminal-rpc': {
    audience: 'urn:lobehub:agent-runtime:terminal-rpc',
    id: true,
    issuer: 'urn:lobehub:internal',
    purpose: 'agent-runtime-terminal-rpc',
  },
  // What a page shows the API service in Go (`APITicket` in `go/pkg/verify/tickets.go`).
  'api-ticket': {
    audience: 'urn:lobehub:api',
    id: true,
    issuer: 'urn:lobehub:internal',
    purpose: 'api-ticket',
  },
  'managed-device': { purpose: MANAGED_DEVICE_JWT_PURPOSE },
  'mcp-device-callback': {
    audience: 'urn:lobehub:mcp-device-callback',
    id: true,
    issuer: 'urn:lobehub:internal',
    purpose: 'mcp-device-callback',
  },
  'tunnel-access': { purpose: TUNNEL_ACCESS_JWT_PURPOSE },
  'workspace-device-connect': { purpose: WORKSPACE_DEVICE_CONNECT_JWT_PURPOSE },
} as const satisfies Record<string, TokenType>;

export interface TokenRequest {
  /** The claims of the type. An empty one is left out. */
  claims?: Record<string, unknown>;
  /** A time span such as `4h`, or a moment. */
  expires: Date | string;
  subject?: string;
}

const UNIT_MS = {
  d: 86_400_000,
  h: 3_600_000,
  m: 60_000,
  s: 1000,
  w: 604_800_000,
  y: 31_557_600_000,
};

/** Milliseconds from now, for the time spans that `jose` accepts. */
const lifetimeMs = (expires: Date | string) => {
  if (expires instanceof Date) return expires.getTime() - Date.now();
  const [, amount, unit] = /^(\d+(?:\.\d+)?) ?([a-z])/i.exec(expires) ?? [];
  const factor = UNIT_MS[unit?.toLowerCase() as keyof typeof UNIT_MS];
  if (!factor) throw new Error(`"${expires}" is not a time span`);
  return Math.round(Number(amount) * factor);
};

/** The service issues nothing for longer. `INTERNAL_JWT_EXPIRATION` can ask for more. */
const MAX_LIFETIME_MS = UNIT_MS.d;

/** Whether the OIDC service signs the internal tokens, rather than this server. */
export const isIssuedByOidcService = () => !!oidcServiceClient(TokenService);

const withoutEmpty = (claims: Record<string, unknown> = {}) =>
  Object.fromEntries(
    Object.entries(claims).filter(([, value]) => value !== undefined && value !== ''),
  );

/**
 * Asks the OIDC service for a token of a type it has registered. Returns `undefined`
 * without the service, so the caller signs it. A deployment uses this for types that only it has.
 */
export const issueByOidcService = async (
  type: string,
  { claims, expires, subject }: TokenRequest,
) => {
  const service = oidcServiceClient(TokenService);
  if (!service) return undefined;
  const ms = Math.min(lifetimeMs(expires), MAX_LIFETIME_MS);
  const { token } = await service.issueToken({
    // Drops what JSON cannot carry, which a structured clone keeps.
    // oxlint-disable-next-line unicorn/prefer-structured-clone
    claims: JSON.parse(JSON.stringify(withoutEmpty(claims))),
    subject,
    ttl: { nanos: (ms % 1000) * 1_000_000, seconds: BigInt(Math.trunc(ms / 1000)) },
    type,
  });
  return token;
};

const signLocally = async (type: TokenType, { claims, expires, subject }: TokenRequest) => {
  const { key, kid } = await getSigningKey();
  const jwt = new SignJWT({
    ...type.claims,
    ...claims,
    ...(type.purpose && { purpose: type.purpose }),
  })
    .setProtectedHeader({ alg: 'RS256', kid, ...(type.typ && { typ: type.typ }) })
    .setIssuedAt()
    .setExpirationTime(expires);
  if (type.issuer) jwt.setIssuer(type.issuer);
  if (type.audience) jwt.setAudience(type.audience);
  if (subject) jwt.setSubject(subject);
  if (type.id) jwt.setJti(crypto.randomUUID());
  return jwt.sign(key);
};

/**
 * Has the OIDC service sign a token, or signs it here in a deployment without the service. There is
 * no way back to the local key when the service does not answer: it decides what the tokens say.
 */
export const issueToken = async (type: keyof typeof TOKEN_TYPES, request: TokenRequest) =>
  (await issueByOidcService(type, request)) ??
  signLocally(TOKEN_TYPES[type], { ...request, claims: withoutEmpty(request.claims) });

/**
 * During a rolling upgrade, an older OIDC service explicitly rejects the two
 * new optional CLI sandbox claims. Only that precise protocol response permits
 * retrying the same signer without the delegation capability. Never treat an
 * authorization, transport, or other validation failure as compatibility.
 */
export const isUnsupportedDeviceExecClaim = (error: unknown): boolean =>
  error instanceof ConnectError &&
  error.code === Code.InvalidArgument &&
  (error.rawMessage === 'the type has no claim "device_exec_operation_id"' ||
    error.rawMessage === 'the type has no claim "device_exec_workspace_id"');
