import {
  type AscEnvelope,
  AscError,
  type AscIdentityKeyPair,
  type AscPairedClients,
  type AscRequest,
  type AscSecretKind,
  type AscTarget,
  createRequest,
  EphemeralRecipient,
} from '../asc';
import { usageForTarget } from './usage';
import { type SecretHandle, SecretVault } from './vault';

/** Who this device is to a person's client: a stable id and name, signed by its identity key. */
export interface ExecutorProfile {
  executorId: string;
  executorName: string;
}

export interface CreateSecretRequestParams {
  /** The Agent's own words about why; shown as unverified, not bound. */
  agentClaim?: string;
  /**
   * The device id to sign as, when this machine is known by several (its personal id and one per
   * workspace it is shared into). Defaults to the profile's.
   */
  executorId?: string;
  kind?: AscSecretKind;
  label: string;
  /** The Agent run the secret is for; bound into the signature and the AAD. */
  runId: string;
  /** The device's own description of the target, shown as system-observed. */
  systemObserved: string;
  /** What this device observed and will type into; bound via its hashes. */
  target: AscTarget;
  ttlSec?: number;
}

interface Pending {
  recipient: EphemeralRecipient;
  request: AscRequest;
}

export type DeviceSecretErrorCode = 'unknown_request' | 'unsupported_target';

export class DeviceSecretError extends Error {
  constructor(
    readonly code: DeviceSecretErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DeviceSecretError';
  }
}

/**
 * The device side of ASC/1: this device is the Executor. For each request it creates a fresh
 * single-use recipient key, signs the request with its long-term identity, and keeps both in
 * memory only. An envelope a person's client sealed opens once into the {@link SecretVault}; the
 * model only ever gets the handle.
 */
export class SecretExecutor {
  readonly vault: SecretVault;
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly deps: {
      identity: () => AscIdentityKeyPair | Promise<AscIdentityKeyPair>;
      now?: () => number;
      pairedClients?: () => AscPairedClients;
      profile: () => ExecutorProfile;
    },
  ) {
    this.vault = new SecretVault(deps.now);
  }

  private now() {
    return (this.deps.now ?? Date.now)();
  }

  /** Sign a request for a target this device can type into. Holds its recipient until used. */
  async createRequest(params: CreateSecretRequestParams): Promise<AscRequest> {
    this.sweep();
    if (!usageForTarget(params.target.kind))
      throw new DeviceSecretError(
        'unsupported_target',
        `This device cannot type a secret into a ${params.target.kind} target`,
      );
    const identity = await this.deps.identity();
    const recipient = await EphemeralRecipient.create();
    const request = createRequest({
      ephPub: recipient.publicKey,
      executor: {
        ...this.deps.profile(),
        ...(params.executorId ? { executorId: params.executorId } : {}),
      },
      identity,
      kind: params.kind ?? 'password',
      label: params.label,
      now: this.now(),
      purpose: {
        ...(params.agentClaim ? { agentClaim: params.agentClaim } : {}),
        systemObserved: params.systemObserved,
      },
      requester: { runId: params.runId, source: 'tool' },
      target: params.target,
      ttlSec: params.ttlSec,
    });
    this.pending.set(request.id, { recipient, request });
    return request;
  }

  /**
   * Open the envelope for one of this device's own pending requests. The request it is checked
   * against is the copy this device signed, never one that came back over the wire. Every attempt
   * that reaches decryption uses the recipient up, so a request opens at most once.
   */
  async deliver(envelope: AscEnvelope): Promise<SecretHandle> {
    this.sweep();
    const pending = this.pending.get(envelope.requestId);
    if (!pending)
      throw new DeviceSecretError('unknown_request', 'No open secret request has that id');
    const { recipient, request } = pending;
    let bytes: Uint8Array;
    try {
      bytes = await recipient.open(request, envelope, this.now(), this.deps.pairedClients?.());
    } finally {
      if (recipient.state !== 'pending') this.pending.delete(request.id);
    }
    return this.vault.put(bytes, {
      expiresAt: request.expiresAt,
      runId: request.requester.runId,
      target: {
        argvHash: request.target.argvHash,
        exePath: request.target.exePath,
        kind: request.target.kind,
      },
      usage: usageForTarget(request.target.kind)!,
    });
  }

  /** Drop a request nobody will answer (denied, cancelled, run ended). */
  cancel(requestId: string): boolean {
    const pending = this.pending.get(requestId);
    if (!pending) return false;
    pending.recipient.destroy();
    return this.pending.delete(requestId);
  }

  /** Drop every pending request and held secret: quit, sign-out, identity rotation. */
  clear() {
    for (const { recipient } of this.pending.values()) recipient.destroy();
    this.pending.clear();
    this.vault.clear();
  }

  /** Destroy expired recipients and secrets. Also runs on every call. */
  sweep() {
    const now = this.now();
    for (const [id, { recipient, request }] of this.pending) {
      if (request.expiresAt > now) continue;
      recipient.destroy();
      this.pending.delete(id);
    }
    this.vault.sweep();
  }

  get pendingCount() {
    this.sweep();
    return this.pending.size;
  }
}

export const isDeviceSecretError = (error: unknown): error is DeviceSecretError | AscError =>
  error instanceof DeviceSecretError || error instanceof AscError;
