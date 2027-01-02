import type {
  CompletionSoundSettings,
  DataSyncConfig,
  ImessageBridgeConfig,
  NetworkProxySettings,
  SkillSyncRecord,
  UpdateChannel,
  WindowsShellMode,
} from '@lobechat/electron-client-ipc';
import type { HeteroSessionDirPref } from '@lobechat/types';

export interface ElectronMainStore {
  appTrayVisible: boolean;
  completionSound?: Partial<Omit<CompletionSoundSettings, 'systemSoundDisabled'>> & {
    directory?: string;
    files?: { file: string; mime: string }[];
  };
  dataSyncConfig: DataSyncConfig;
  /**
   * Settings → About → Debug logs: packaged builds also write `debug` records to
   * `<userData>/logs/*.jsonl`. Dev builds always do.
   */
  debugLoggingEnabled: boolean;
  /**
   * Epoch milliseconds at which `debugLoggingEnabled` turns itself off. Absent means it
   * stays on until the user turns it off (`modules/debugLogging`).
   */
  debugLoggingExpiresAt?: number;
  /**
   * Explicit completion state for the multi-step desktop onboarding flow.
   * Undefined preserves the legacy behavior for users who completed onboarding
   * before this marker existed.
   *
   * This covers only the device's local first-run setup. It is not the
   * account onboarding (`users.onboarding.finishedAt`): the renderer checks
   * that after sign-in and sends unfinished accounts to `/onboarding`.
   */
  desktopOnboardingCompleted?: boolean;
  /**
   * This install's ASC/1 Executor identity for the one-time device secret channel: an Ed25519
   * key pair whose seed is wrapped by the OS keychain. Copying a dev instance does not copy the
   * keychain entry, so a copied seed does not open.
   */
  deviceSecretIdentity: StoredDeviceSecretIdentity | null;
  /**
   * What the person saw when pairing each client in `deviceSecretPairedClients`, keyed by its
   * public key, so Settings can name it. Display only: pairing is decided by the key list.
   */
  deviceSecretPairedClientInfo: Record<string, StoredDeviceSecretPairedClientInfo>;
  /**
   * Public keys of the person's clients paired with this device (ASC Auth suite). Only a paired
   * client can send a secret for an input that accepts any value, such as a password field.
   */
  deviceSecretPairedClients: string[];
  encryptedTokens: {
    accessToken?: string;
    expiresAt?: number;
    lastRefreshAt?: number;
    refreshToken?: string;
  };
  gatewayDeviceId: string;
  gatewayEnabled: boolean;
  /**
   * Keep the computer from idle-sleeping while the device gateway connection
   * is enabled, so the device stays reachable from other clients. The display
   * can still sleep.
   */
  gatewayKeepAwake: boolean;
  /**
   * Device gateway address the user chose, used ahead of what the server
   * advertises. Absent by default. Older installs persisted the official
   * gateway here as a default, so that exact value reads as "not configured".
   */
  gatewayUrl?: string;
  /**
   * Legacy, account-less list of shared workspaces. An entry moves into
   * `gatewayWorkspaceEnrollmentsByAccount` once the server shows the signed-in
   * account enrolled it; until then it is kept but never restored.
   */
  gatewayWorkspaceEnrollments?: string[];
  /**
   * Workspaces this machine's personal gateway connection has been shared into
   * (via the `enrollWorkspace` device RPC), per `<serverKey>#<userId>`.
   * Persisted so an app restart can re-open the share connections without
   * re-sharing from the web UI — only for the account that shared them.
   */
  gatewayWorkspaceEnrollmentsByAccount: Record<string, string[]>;
  /**
   * Developer toggle: when true, hetero-agent (CC / Codex) CLI raw streams are
   * traced to disk even in packaged production builds. Dev builds always trace
   * regardless of this flag. Exposed via the Help menu checkbox.
   */
  /**
   * Per-directory import preferences for local CLI session import, keyed by
   * `${source}::${workingDirectory}`. Machine-local by nature (paths only make
   * sense on this device), so it lives here instead of the server DB.
   */
  heteroSessionDirPrefs: Record<string, HeteroSessionDirPref>;
  heteroTracingEnabled: boolean;
  imessageBridgeConfigs: ImessageBridgeConfig[];
  /**
   * Per-account memory of the workspace slug the main window was last in
   * (account = OIDC subject; no entry = personal). The next launch of that
   * account boots the window straight at `/{slug}` — no post-load redirect.
   * Written blind: a slug gone stale (membership revoked elsewhere) still
   * boots, and the renderer settles the real scope from there.
   */
  lastWorkspaceSlugByAccount: Record<string, string>;
  locale: string;
  localFileWorkspaceRoots: string[];
  networkProxy: NetworkProxySettings;
  pendingRestoreRoute: string;
  /** Windows remote control: the account the service was turned on for (it serves that one alone). */
  remoteControlAccount?: { gatewayUrl: string; serverUrl: string; userId: string };
  /**
   * Windows remote control: the secret the service's publisher proves its pipe with, encrypted with
   * safeStorage (base64). Saved when the user turns remote control on; empty before.
   */
  remoteControlPipeSecret?: string;
  /**
   * Settings → About → Remote Debugging: open the Chromium DevTools protocol port on every
   * launch, even in packaged builds, so agents can evaluate code, read store
   * snapshots and take screenshots. Off by default; a change applies on restart.
   */
  remoteDebuggingEnabled: boolean;
  shortcuts: Record<string, string>;
  /**
   * Accounts (`<serverKey>#<userId>`) that keep this computer's skill folders in step with their
   * library. Per account, so signing in as someone else never uploads or downloads on its own.
   */
  skillAutoSyncAccounts: string[];
  /** What this computer synced for each of those accounts, newest first. */
  skillSyncRecords: Record<string, { history: SkillSyncRecord[]; lastSyncedAt?: number }>;
  storagePath: string;
  /**
   * Device streaming, both roles: the identity key each other device signed its sessions with, by
   * device id, pinned the first time it signed (see modules/streaming/identity/peerIdentities).
   */
  streamingPeerIdentities: Record<
    string,
    { pinnedAt: number; publicKey: string; simulatorAllowed?: boolean; verified: 'code' | 'tofu' }
  >;
  /**
   * Device streaming, publisher side: the account's devices open this Mac's Simulators without being
   * asked, unless their key changed or they do not sign.
   */
  streamingSimulatorsTrustAccount: boolean;
  /**
   * Device streaming, publisher side: viewer devices allowed to stream this Mac's desktop without
   * the consent dialog, by device id. Only a SHA-256 of each viewer's credential is kept.
   */
  streamingUnattendedViewers: Record<
    string,
    {
      grantedAt: number;
      hash: string;
      name: string;
      /** The identity key the viewer was allowed with; records from before it have none. */
      publicKey: string;
    }
  >;
  /**
   * Device streaming, viewer side: the unattended credential each publisher Mac issued to this
   * device, by publisher device id, encrypted with safeStorage (base64).
   */
  streamingViewerCredentials: Record<string, string>;
  themeMode: 'dark' | 'light' | 'system';
  updateChannel: UpdateChannel;
  /** Shell used for agent command execution on Windows (ignored elsewhere). */
  windowsShellMode: WindowsShellMode;
}

export type StoreKey = keyof ElectronMainStore;

export interface StoredDeviceSecretPairedClientInfo {
  /** The name the client gave when it asked to pair, as the confirmation showed it. */
  name?: string;
  pairedAt: number;
}

export interface StoredDeviceSecretIdentity {
  createdAt: number;
  /** Raw 32-byte Ed25519 public key, base64url. */
  publicKey: string;
  /** base64 `safeStorage` ciphertext of the base64url Ed25519 seed. */
  wrappedSeed: string;
}
