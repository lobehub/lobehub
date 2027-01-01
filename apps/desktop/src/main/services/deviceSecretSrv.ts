import { hostname } from 'node:os';

import type { DeviceSecretRpcDeps } from '@lobechat/device-control';
import type { DeviceSecretPairedClient, DeviceSecretSettings } from '@lobechat/electron-client-ipc';
import type { StreamIdentity, StreamIdentityFields } from '@lobechat/electron-client-ipc/streaming';
import * as sharedKeychain from '@lobechat/electron-mac-keychain';
import {
  type AscEnvelope,
  type AscIdentityKeyPair,
  type AscRequest,
  checkBoundTarget,
  checkSecureFieldTarget,
  checkTerminalPasswordTarget,
  fingerprintClientKey,
  fingerprintIdentityKey,
  formatFingerprintForDisplay,
  formatPairingCode,
  fromBase64Url,
  generateIdentity,
  identityFromSeed,
  isPasswordProgram,
  pairedClientsFrom,
  pairingCode,
  parseClientPublicKey,
  SecretExecutor,
  type SecretHandle,
  secureFieldTarget,
  terminalTarget,
  toBase64Url,
} from '@lobechat/secret-channel';
import { dialog, safeStorage } from 'electron';

import {
  getLocalTerms,
  LocalTermError,
  type LocalTermSession,
} from '@/modules/deviceSecret/localTerm';
import {
  hasAccessibilityAccess,
  probeFocusedElement,
  probeTerminalState,
  typeIntoSecureField,
} from '@/modules/deviceSecret/platform';
import { signStreamIdentity } from '@/modules/streaming/identity/crypto';
import { getRemoteTerminals } from '@/modules/terminal/remote';
import type { StoredDeviceSecretIdentity, StoredDeviceSecretPairedClientInfo } from '@/types/store';
import { createLogger } from '@/utils/logger';
import { setDesktopUserAgentHeader } from '@/utils/user-agent';

import GatewayConnectionService from './gatewayConnectionSrv';
import { type ServiceLifecycle, ServiceModule } from './index';

const logger = createLogger('services:DeviceSecretSrv');

const SWEEP_INTERVAL_MS = 30 * 1000;

/** How long the pairing prompt waits for the person; the relay gives up a little later. */
const PAIR_PROMPT_MS = 45 * 1000;

/** Shape check for an envelope from the relay; the executor verifies it cryptographically. */
const parseEnvelope = (value: unknown): AscEnvelope => {
  const envelope = value as Partial<AscEnvelope> | null;
  if (
    !envelope ||
    typeof envelope.requestId !== 'string' ||
    typeof envelope.ct !== 'string' ||
    typeof envelope.enc !== 'string' ||
    typeof envelope.suite !== 'string' ||
    envelope.v !== 1
  )
    throw new Error('Malformed secret envelope');
  return envelope as AscEnvelope;
};
const ENTER = new Uint8Array([0x0d]);

const NO_ACCESSIBILITY =
  'LobeHub does not have Accessibility permission, so it cannot type into password fields. Ask the person to allow LobeHub in System Settings → Privacy & Security → Accessibility, then try again.';

/**
 * A terminal a request can name: a shell this app opened for a device-terminal caller, or an
 * `lh term` session on this machine.
 */
interface ResolvedTerminal {
  pid: number;
  /** Where the prompt is, for the line the card shows as observed by the device. */
  place: string;
  /** Type the secret, then Enter. */
  type: (bytes: Uint8Array) => Promise<void>;
}

export interface SecretUseResult {
  /** Model-facing outcome; never contains the secret. */
  message: string;
  ok: boolean;
}

/** What a person's client pins for this device (ASC/1 Executor identity). */
export interface DeviceSecretIdentity {
  executorId: string;
  executorName: string;
  /** `SHA256:` + base64url of the identity public key; clients pin it. */
  identityKeyFp: string;
  identityPublicKey: string;
}

export interface SecretRequestParams {
  /** The Agent's own words about why; shown as unverified. */
  agentClaim?: string;
  /** The device id to sign as: a workspace share's own id, or this device's personal id. */
  executorId?: string;
  label: string;
  runId: string;
}

/**
 * The device side of the one-time secret channel, on ASC/1 (`@lobechat/secret-channel`).
 *
 * This device is the Executor. Its long-term Ed25519 identity is wrapped by the OS keychain; for
 * each request it observes the target (the terminal's foreground program, or the app holding the
 * focused password field), signs a request bound to it with a fresh single-use recipient key, and
 * keeps that key in memory only. The person's client checks the signature against the identity it
 * pinned, seals the value to that key, and the relay can neither read nor redirect it. The value
 * opens once into the vault; the model gets a handle, and typing re-checks that the target is
 * still the one the request named.
 *
 * Nothing here logs, persists or returns a plaintext value.
 */
export default class DeviceSecretSrv extends ServiceModule implements ServiceLifecycle {
  private readonly executor = new SecretExecutor({
    identity: () => this.loadIdentity(),
    pairedClients: () => pairedClientsFrom(this.pairedClientKeys()),
    profile: () => this.profile(),
  });

  private sweepTimer?: NodeJS.Timeout;

  private ensureSweep() {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => this.executor.sweep(), SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  private profile() {
    return {
      executorId: this.app.getService(GatewayConnectionService).getDeviceId(),
      executorName: hostname(),
    };
  }

  private storedIdentity(): StoredDeviceSecretIdentity | null {
    return (
      (this.app.storeManager.get('deviceSecretIdentity') as StoredDeviceSecretIdentity | null) ??
      null
    );
  }

  /** This app's old per-app seed, if one was stored before the shared key; used once to migrate. */
  private legacySeed(): Uint8Array | null {
    const stored = this.storedIdentity();
    // A stored seed that cannot be decrypted throws: replacing it would break every existing pin.
    return stored
      ? fromBase64Url(safeStorage.decryptString(Buffer.from(stored.wrappedSeed, 'base64')))
      : null;
  }

  private createLegacyIdentity(): StoredDeviceSecretIdentity {
    if (!safeStorage.isEncryptionAvailable())
      throw new Error('The system keychain is unavailable, so this device cannot receive secrets');
    const identity = generateIdentity();
    const stored: StoredDeviceSecretIdentity = {
      createdAt: Date.now(),
      publicKey: identity.publicKey,
      wrappedSeed: safeStorage.encryptString(toBase64Url(identity.secretKey)).toString('base64'),
    };
    identity.secretKey.fill(0);
    this.app.storeManager.set('deviceSecretIdentity', stored);
    logger.info(`Created device secret identity ${fingerprintIdentityKey(stored.publicKey)}`);
    return stored;
  }

  /**
   * The signing identity for this device, as a key pair.
   *
   * Prefers one identity per machine, held in a keychain group LobeHub and Lobot share
   * (`@lobechat/electron-mac-keychain`): read it, and on first use migrate this app's old per-app
   * seed or generate one — `addSeed` never overwrites, so the first app to run wins the group and
   * the other re-reads the winner. Where the build is not signed for that group (or is not
   * macOS) it falls back to the per-app `safeStorage` identity, unchanged.
   */
  private loadIdentity(): AscIdentityKeyPair {
    let shared = sharedKeychain.readSeed();
    if (shared.state === 'empty') {
      sharedKeychain.addSeed(this.legacySeed() ?? generateIdentity().secretKey);
      // Read back rather than trust ours: the other app may have stored one first.
      shared = sharedKeychain.readSeed();
      if (shared.state !== 'found') throw new Error('The shared device identity was not stored');
    }
    if (shared.state === 'found') return identityFromSeed(new Uint8Array(shared.seed));

    const stored = this.storedIdentity() ?? this.createLegacyIdentity();
    const seed = fromBase64Url(
      safeStorage.decryptString(Buffer.from(stored.wrappedSeed, 'base64')),
    );
    const identity = identityFromSeed(seed);
    if (identity.publicKey !== stored.publicKey)
      throw new Error('The device secret identity does not match its stored public key');
    return identity;
  }

  private pairedClientKeys(): string[] {
    return (this.app.storeManager.get('deviceSecretPairedClients') as string[] | undefined) ?? [];
  }

  /** The identity a person's client pins for this device; creates it on first use. */
  getIdentity(): DeviceSecretIdentity {
    const { publicKey } = this.loadIdentity();
    return {
      ...this.profile(),
      identityKeyFp: fingerprintIdentityKey(publicKey),
      identityPublicKey: publicKey,
    };
  }

  /**
   * Signs this device's part of a stream session (session, role, both device ids, its DTLS
   * fingerprint) with the same identity it registers. Only these structured fields are ever signed
   * for streaming, so a caller cannot obtain a signature that means anything elsewhere.
   */
  signStreamIdentity(fields: StreamIdentityFields): StreamIdentity {
    const { secretKey } = this.loadIdentity();
    try {
      return signStreamIdentity(fields, secretKey);
    } finally {
      secretKey.fill(0);
    }
  }

  /**
   * Replace the identity and drop every pending request and held secret. Clients that pinned the
   * old fingerprint refuse the new one until the person confirms it again. On a machine that shares
   * the key, this replaces the one identity both apps use.
   */
  rotateIdentity(): DeviceSecretIdentity {
    this.executor.clear();
    if (sharedKeychain.readSeed().state === 'unavailable') {
      this.createLegacyIdentity();
    } else {
      sharedKeychain.writeSeed(generateIdentity().secretKey);
    }
    return this.getIdentity();
  }

  /**
   * Pair a person's client (its X25519 public key), so it may send secrets for inputs that accept
   * any value. Pairing must only follow the person's confirmation on this device.
   */
  pairClient(publicKey: string, name?: string): string {
    const key = parseClientPublicKey(publicKey);
    const keys = new Set([...this.pairedClientKeys(), key]);
    this.app.storeManager.set('deviceSecretPairedClients', [...keys]);
    this.app.storeManager.set('deviceSecretPairedClientInfo', {
      ...this.pairedClientInfo(),
      [key]: { name: name?.trim().slice(0, 64) || undefined, pairedAt: Date.now() },
    });
    return fingerprintClientKey(key);
  }

  private pairedClientInfo(): Record<string, StoredDeviceSecretPairedClientInfo> {
    return (
      (this.app.storeManager.get('deviceSecretPairedClientInfo') as
        Record<string, StoredDeviceSecretPairedClientInfo> | undefined) ?? {}
    );
  }

  /** The paired clients, newest first; clients paired before names were kept have none. */
  listPairedClients(): DeviceSecretPairedClient[] {
    const info = this.pairedClientInfo();
    return this.pairedClientKeys()
      .map((publicKey) => ({
        fingerprint: fingerprintClientKey(publicKey),
        name: info[publicKey]?.name,
        pairedAt: info[publicKey]?.pairedAt,
        publicKey,
      }))
      .sort((a, b) => (b.pairedAt ?? 0) - (a.pairedAt ?? 0));
  }

  /** Everything Settings shows: this device's identity code and its paired clients. */
  getSettings(): DeviceSecretSettings {
    return {
      identityCode: formatFingerprintForDisplay(this.getIdentity().identityKeyFp),
      pairedClients: this.listPairedClients(),
    };
  }

  /**
   * A client asks to be paired: show the person at this device the client's name and the six
   * digits their client shows, and pair it only if they allow it before the prompt times out.
   */
  async pairWithConfirmation({
    clientName,
    clientPublicKey,
  }: {
    clientName: string;
    clientPublicKey: string;
  }): Promise<{ paired: boolean }> {
    const key = parseClientPublicKey(clientPublicKey);
    if (this.pairedClientKeys().includes(key)) return { paired: true };
    const code = formatPairingCode(pairingCode(key, this.getIdentity().identityKeyFp));
    const t = this.app.i18n.ns('dialog');
    const name = clientName.trim().slice(0, 64) || t('deviceSecretPair.unknownClient');
    const window = this.app.browserManager.getMainWindow()?.browserWindow;
    window?.show();
    const timeout = AbortSignal.timeout(PAIR_PROMPT_MS);
    const options = {
      buttons: [t('deviceSecretPair.allow'), t('deviceSecretPair.deny')],
      cancelId: 1,
      defaultId: 1,
      detail: t('deviceSecretPair.detail', { code }),
      message: t('deviceSecretPair.message', { name }),
      signal: timeout,
      title: t('deviceSecretPair.title'),
      type: 'question' as const,
    };
    const { response } = await (window
      ? dialog.showMessageBox(window, options)
      : dialog.showMessageBox(options));
    if (response !== 0 || timeout.aborted) return { paired: false };
    this.pairClient(key, name);
    logger.info(`Paired a device secret client ${fingerprintClientKey(key)}`);
    return { paired: true };
  }

  unpairClient(publicKey: string): boolean {
    const keys = this.pairedClientKeys();
    const next = keys.filter((key) => key !== publicKey);
    this.app.storeManager.set('deviceSecretPairedClients', next);
    const { [publicKey]: _removed, ...info } = this.pairedClientInfo();
    this.app.storeManager.set('deviceSecretPairedClientInfo', info);
    return next.length !== keys.length;
  }

  /**
   * Ask for the password the focused field wants. Focus must already be on a system password
   * field; the request names the app it is in, and typing later refuses any other app.
   */
  async requestForSecureField(params: SecretRequestParams): Promise<AscRequest> {
    if (!hasAccessibilityAccess()) throw new Error(NO_ACCESSIBILITY);
    const probe = await probeFocusedElement();
    const guard = checkSecureFieldTarget(probe?.focused);
    if (!guard.ok || !probe) throw new Error(guard.reason ?? 'Refused');
    if (!probe.app.path) throw new Error('The app holding the password field could not be read.');
    const request = await this.executor.createRequest({
      ...params,
      systemObserved: `A password field in ${probe.app.name || probe.app.path} has focus`,
      target: secureFieldTarget({ appName: probe.app.name, exePath: probe.app.path }),
    });
    this.ensureSweep();
    return request;
  }

  /**
   * Ask for the password a terminal is prompting for: a device terminal, or an `lh term` session
   * on this machine (see {@link resolveTerminal}). It must already sit at a password prompt (the
   * input is hidden); the request names that exact command, and the person decides.
   */
  async requestForTerminal(
    params: SecretRequestParams & { terminalId: string },
  ): Promise<AscRequest> {
    const terminal = await this.resolveTerminal(params.terminalId);
    const state = await probeTerminalState(terminal.pid);
    const guard = checkTerminalPasswordTarget(state);
    if (!guard.ok || !state) throw new Error(guard.reason ?? 'Refused');
    const target = terminalTarget({ argv: state.argv, exePath: state.foregroundCommand });
    const request = await this.executor.createRequest({
      agentClaim: params.agentClaim,
      executorId: params.executorId,
      label: params.label,
      runId: params.runId,
      systemObserved: `\`${target.argvDisplay}\` is waiting for a password in ${terminal.place}${isPasswordProgram(state.foregroundCommand) ? '' : '. It is not a standard password program such as sudo: answer only if you recognise the command'}`,
      target,
    });
    this.ensureSweep();
    return request;
  }

  /** Open an envelope the relay forwarded for one of this device's requests; returns the handle. */
  async deliver(envelope: AscEnvelope): Promise<SecretHandle> {
    const handle = await this.executor.deliver(envelope);
    logger.info(`Received secret for request ${envelope.requestId} (${handle.usage})`);
    return handle;
  }

  /** Drop a request nobody will answer. */
  cancel(requestId: string): boolean {
    return this.executor.cancel(requestId);
  }

  /** Type the secret into the focused password field of the app the request named. */
  async typeIntoSecureField(handle: string): Promise<SecretUseResult> {
    const held = this.executor.vault.describe(handle);
    if (!held) return { message: 'That secret is unknown, already used or expired.', ok: false };
    if (held.usage !== 'type:secure-field')
      return { message: 'That secret is for a terminal password prompt.', ok: false };
    if (!hasAccessibilityAccess()) return { message: NO_ACCESSIBILITY, ok: false };

    // Probe first (types nothing), so focus on the wrong input leaves the handle usable once the
    // model moves focus back to the password field.
    const probe = await probeFocusedElement();
    const guard = checkSecureFieldTarget(probe?.focused);
    if (!guard.ok) return { message: guard.reason ?? 'Refused', ok: false };
    const bound = checkBoundTarget(
      held.target,
      probe && secureFieldTarget({ appName: probe.app.name, exePath: probe.app.path }),
    );
    if (!bound.ok) return { message: bound.reason ?? 'Refused', ok: false };

    return this.executor.vault.consume(handle, 'type:secure-field', async (bytes) => {
      // The script checks focus and the app again in the same step as the keystroke.
      const { focused, typed } = await typeIntoSecureField(bytes, {
        expectApp: held.target?.exePath,
      });
      if (!typed) {
        return {
          message:
            checkSecureFieldTarget(focused).reason ??
            'Focus moved to another app before typing; the secret was not typed.',
          ok: false,
        };
      }
      return { message: 'Typed the secret into the focused password field.', ok: true };
    });
  }

  /** Type the secret plus Enter at the password prompt the request named. */
  async typeIntoTerminal(handle: string, terminalId: string): Promise<SecretUseResult> {
    const held = this.executor.vault.describe(handle);
    if (!held) return { message: 'That secret is unknown, already used or expired.', ok: false };
    if (held.usage !== 'type:terminal-password')
      return { message: 'That secret is for a password field.', ok: false };

    /** The terminal, if it still sits at the prompt the request was bound to. */
    const check = async (): Promise<ResolvedTerminal | SecretUseResult> => {
      let terminal: ResolvedTerminal;
      try {
        terminal = await this.resolveTerminal(terminalId);
      } catch (error) {
        return { message: (error as Error).message, ok: false };
      }
      const state = await probeTerminalState(terminal.pid);
      const guard = checkTerminalPasswordTarget(state);
      if (!guard.ok || !state) return { message: guard.reason ?? 'Refused', ok: false };
      const bound = checkBoundTarget(
        held.target,
        terminalTarget({ argv: state.argv, exePath: state.foregroundCommand }),
      );
      if (!bound.ok) return { message: bound.reason ?? 'Refused', ok: false };
      return terminal;
    };

    // Check before taking the secret out, so a terminal that is not ready leaves the handle usable.
    const first = await check();
    if ('ok' in first) return first;

    return this.executor.vault.consume(handle, 'type:terminal-password', async (bytes) => {
      const terminal = await check();
      if ('ok' in terminal) return terminal;
      // The terminal must be the one checked before the secret came out, not a new session that
      // took its name in between.
      if (terminal.pid !== first.pid)
        return { message: 'That terminal session changed; the secret was not typed.', ok: false };
      try {
        await terminal.type(bytes);
      } catch (error) {
        // The host's reason only: no error here carries the typed text.
        return {
          message: `Typing the secret failed, and it is used up; ask for it again. ${(error as Error).message}`,
          ok: false,
        };
      }
      return { message: 'Typed the secret at the terminal password prompt.', ok: true };
    });
  }

  /**
   * Find the terminal a request names. A shell this app opened for a device-terminal caller wins;
   * otherwise the id is taken as the name of an `lh term` session on this machine, so an Agent on
   * this computer can ask for a password at the prompt of a session it started itself.
   */
  private async resolveTerminal(terminalId: string): Promise<ResolvedTerminal> {
    const remote = getRemoteTerminals();
    const remotePid = remote.livePid(terminalId);
    if (remotePid !== undefined) {
      return {
        pid: remotePid,
        place: 'a device terminal',
        type: async (bytes) => {
          remote.writeBytes(terminalId, bytes);
          remote.writeBytes(terminalId, ENTER);
        },
      };
    }

    const local = getLocalTerms();
    let session: LocalTermSession;
    try {
      session = await local.findSession(terminalId);
    } catch (error) {
      if (!(error instanceof LocalTermError)) throw error;
      if (error.code === 'not_found')
        throw new Error(`No device terminal or \`lh term\` session is named "${terminalId}".`, {
          cause: error,
        });
      if (error.code === 'not_running')
        throw new Error('That terminal session is not running.', { cause: error });
      throw new Error(
        `No device terminal is named "${terminalId}", and the \`lh term\` sessions on this machine could not be read: ${error.message}`,
        { cause: error },
      );
    }
    return {
      pid: session.pid,
      place: 'an `lh term` session on this device',
      type: async (bytes) => {
        // A transient string is unavoidable here: the host takes JSON. `fatal` refuses bytes that
        // are not text rather than typing a mangled password.
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        // Text and Enter go in two sends. A send ending in Enter makes the host remember the typed
        // line to recognise its echo, and that line would be the secret.
        await local.send(terminalId, { text });
        await local.send(terminalId, { enter: true });
      },
    };
  }

  /**
   * Type a held secret for the run that asked: the handle works only for the run its request was
   * signed for, and only where that request said (a terminal needs its id).
   */
  async typeForRun(params: {
    handle: string;
    runId: string;
    terminalId?: string;
  }): Promise<SecretUseResult> {
    const held = this.executor.vault.describe(params.handle);
    if (!held) return { message: 'That secret is unknown, already used or expired.', ok: false };
    if (held.runId !== params.runId)
      return { message: 'That secret was requested by another run.', ok: false };
    if (held.usage === 'type:secure-field') return this.typeIntoSecureField(params.handle);
    if (!params.terminalId)
      return {
        message: 'Name the device terminal or `lh term` session waiting at the password prompt.',
        ok: false,
      };
    return this.typeIntoTerminal(params.handle, params.terminalId);
  }

  /** The device-gateway RPCs of the secret channel, for the device-control dispatcher. */
  gatewayDeps(): DeviceSecretRpcDeps {
    return {
      cancel: ({ requestId }) => this.cancel(requestId),
      create: ({ target, terminalId, ...params }) =>
        target === 'terminal'
          ? this.requestForTerminal({ ...params, terminalId: terminalId ?? '' })
          : this.requestForSecureField(params),
      deliver: async ({ envelope }) => this.deliver(parseEnvelope(envelope)),
      pair: (params) => this.pairWithConfirmation(params),
      type: (params) => this.typeForRun(params),
    };
  }

  /**
   * Register this device's identity with the server, so it can relay requests this device signs
   * and clients can pin its fingerprint. Called on every gateway connect: for the personal
   * connection under this device's own id, and for each workspace share under the id it holds in
   * that workspace (`workspace`). One key signs for all of them. A server without the secret
   * channel answers 404 and nothing happens.
   */
  async registerIdentity(
    { serverUrl, token }: { serverUrl: string; token: string },
    workspace?: { deviceId: string; workspaceId: string },
  ) {
    try {
      const { executorId, executorName, identityKeyFp, identityPublicKey } = this.getIdentity();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Oidc-Auth': token,
        ...(workspace && { 'X-Workspace-Id': workspace.workspaceId }),
      };
      setDesktopUserAgentHeader(headers);
      const res = await fetch(`${serverUrl}/trpc/lambda/channel.deviceSecret.registerIdentity`, {
        body: JSON.stringify({
          json: {
            deviceId: workspace?.deviceId ?? executorId,
            executorName,
            identityKeyFp,
            identityPublicKey,
          },
        }),
        headers,
        method: 'POST',
      });
      if (!res.ok && res.status !== 404)
        logger.warn(`Registering the device secret identity failed (${res.status})`);
    } catch (error) {
      // Never blocks the gateway connection: without an identity this device just cannot take
      // secret requests until the next connect registers it.
      logger.warn('Could not register the device secret identity:', error);
    }
  }

  /** Drop a secret the model no longer needs. */
  revoke(handle: string): boolean {
    return this.executor.vault.revoke(handle);
  }

  destroy() {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.executor.clear();
  }
}
