import { toBase64Url } from '@lobechat/secret-channel';

import type { BoundTarget, SecretUsage } from './usage';

/** What the model sees in place of the secret. */
export interface SecretHandle {
  expiresAt: number;
  handle: string;
  usage: SecretUsage;
}

interface Entry {
  bytes: Uint8Array;
  expiresAt: number;
  /** The Agent run the signed request was for; only that run may use the secret. */
  runId?: string;
  /** The target the signed request named; using the secret anywhere else is refused. */
  target?: BoundTarget;
  usage: SecretUsage;
}

export type VaultErrorCode = 'unknown_handle' | 'usage_not_allowed';

export class VaultError extends Error {
  constructor(
    readonly code: VaultErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'VaultError';
  }
}

const HANDLE_PREFIX = 'secret://';

const newHandle = (): string => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return HANDLE_PREFIX + toBase64Url(bytes);
};

/**
 * In-memory holder for opened secrets. It never serializes, logs or persists a
 * value: a secret is used once through {@link consume} and its bytes are
 * zeroed right after, or zeroed on expiry / {@link clear}. No method returns
 * the plaintext to a caller that could keep it.
 */
export class SecretVault {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Take ownership of `bytes` (the caller must drop its reference). */
  put(
    bytes: Uint8Array,
    opts: { expiresAt: number; runId?: string; target?: BoundTarget; usage: SecretUsage },
  ): SecretHandle {
    this.sweep();
    const handle = newHandle();
    this.entries.set(handle, {
      bytes,
      expiresAt: opts.expiresAt,
      runId: opts.runId,
      target: opts.target,
      usage: opts.usage,
    });
    return { expiresAt: opts.expiresAt, handle, usage: opts.usage };
  }

  has(handle: string): boolean {
    this.sweep();
    return this.entries.has(handle);
  }

  /** What a live handle may be used for; never the value. */
  describe(
    handle: string,
  ): { runId?: string; target?: BoundTarget; usage: SecretUsage } | undefined {
    this.sweep();
    const entry = this.entries.get(handle);
    return entry && { runId: entry.runId, target: entry.target, usage: entry.usage };
  }

  /**
   * Use a secret exactly once. The entry is removed before `use` runs, so a
   * failed or concurrent attempt cannot reuse it, and its bytes are zeroed
   * when `use` settles — whatever `use` did with the buffer.
   */
  async consume<T>(
    handle: string,
    usage: SecretUsage,
    use: (bytes: Uint8Array) => Promise<T> | T,
  ): Promise<T> {
    this.sweep();
    const entry = this.entries.get(handle);
    if (!entry) throw new VaultError('unknown_handle', 'Secret handle is unknown, used or expired');
    if (entry.usage !== usage)
      throw new VaultError('usage_not_allowed', `Secret may only be used for ${entry.usage}`);

    this.entries.delete(handle);
    try {
      return await use(entry.bytes);
    } finally {
      entry.bytes.fill(0);
    }
  }

  /** Drop one secret without using it. */
  revoke(handle: string): boolean {
    const entry = this.entries.get(handle);
    if (!entry) return false;
    entry.bytes.fill(0);
    return this.entries.delete(handle);
  }

  /** Zero and drop everything — on app quit, logout or device unbinding. */
  clear(): void {
    for (const entry of this.entries.values()) entry.bytes.fill(0);
    this.entries.clear();
  }

  /** Zero and drop expired secrets. Also runs on every access. */
  sweep(): void {
    const now = this.now();
    for (const [handle, entry] of this.entries) {
      if (entry.expiresAt > now) continue;
      entry.bytes.fill(0);
      this.entries.delete(handle);
    }
  }

  get size(): number {
    this.sweep();
    return this.entries.size;
  }
}
