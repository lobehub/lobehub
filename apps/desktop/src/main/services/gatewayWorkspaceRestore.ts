import type { EnrollWorkspaceResult } from '@lobechat/device-control';
import type { GatewayClient } from '@lobechat/device-gateway-client';

import type { ElectronMainStore } from '@/types/store';

import type {
  PersonalSharedWorkspacesProvider,
  WorkspaceDeviceChecker,
  WorkspaceTokenProvider,
} from './gatewayConnectionHandlers';

export interface WorkspaceEnrollmentStoreBackend {
  delete: (key: 'gatewayWorkspaceEnrollments') => void;
  get: (key: 'gatewayWorkspaceEnrollments' | 'gatewayWorkspaceEnrollmentsByAccount') => unknown;
  set: <K extends 'gatewayWorkspaceEnrollments' | 'gatewayWorkspaceEnrollmentsByAccount'>(
    key: K,
    value: ElectronMainStore[K],
  ) => void;
}

/**
 * Persistence for workspace share enrollments in Electron's local store, scoped
 * by `<serverKey>#<userId>` with migration support for pre-scoping records.
 */
export class WorkspaceEnrollmentStore {
  constructor(private readonly store: WorkspaceEnrollmentStoreBackend) {}

  private getByAccount(): Record<string, string[]> {
    const stored = this.store.get('gatewayWorkspaceEnrollmentsByAccount');
    return stored && typeof stored === 'object' ? (stored as Record<string, string[]>) : {};
  }

  getPersisted(accountKey: string): string[] {
    const stored = this.getByAccount()[accountKey];
    return Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [];
  }

  private setPersisted(accountKey: string, workspaceIds: string[]) {
    const { [accountKey]: _previous, ...rest } = this.getByAccount();
    this.store.set(
      'gatewayWorkspaceEnrollmentsByAccount',
      workspaceIds.length > 0 ? { ...rest, [accountKey]: workspaceIds } : rest,
    );
  }

  persist(accountKey: string, workspaceId: string) {
    const current = this.getPersisted(accountKey);
    if (current.includes(workspaceId)) return;
    this.setPersisted(accountKey, [...current, workspaceId]);
  }

  removePersisted(accountKey: string, workspaceId: string) {
    const current = this.getPersisted(accountKey);
    if (!current.includes(workspaceId)) return;
    this.setPersisted(
      accountKey,
      current.filter((id) => id !== workspaceId),
    );
  }

  getLegacy(): string[] {
    const stored = this.store.get('gatewayWorkspaceEnrollments');
    return Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [];
  }

  removeLegacy(workspaceId: string) {
    const current = this.getLegacy();
    if (!current.includes(workspaceId)) return;
    const rest = current.filter((id) => id !== workspaceId);
    if (rest.length > 0) this.store.set('gatewayWorkspaceEnrollments', rest);
    else this.store.delete('gatewayWorkspaceEnrollments');
  }

  /** Move a pre-scoping record to the account the server confirmed owns it. */
  adoptLegacy(accountKey: string, workspaceId: string) {
    this.persist(accountKey, workspaceId);
    this.removeLegacy(workspaceId);
  }
}

export interface WorkspaceRestoreDeps {
  accountKey: string;
  enrollments: WorkspaceEnrollmentStore;
  getExistingClient: (workspaceId: string) => GatewayClient | undefined;
  isCurrentSession: () => boolean;
  logger: { info: (msg: string) => void; warn: (msg: string, ...args: unknown[]) => void };
  openWorkspaceClient: (workspaceId: string, token: string) => Promise<EnrollWorkspaceResult>;
  personalDeviceId: string | null;
  personalSharedWorkspacesProvider: PersonalSharedWorkspacesProvider | null;
  resolveWorkspaceDeviceIdentity: (workspaceId: string) => Promise<EnrollWorkspaceResult>;
  serverUrl: string;
  userId: string | null;
  workspaceDeviceChecker: WorkspaceDeviceChecker | null;
  workspaceTokenProvider: WorkspaceTokenProvider | null;
}

/**
 * Reconcile this desktop install's workspace share connections against both
 * local persistence and the server's `sharedWorkspaces` list for this personal
 * device. Reopens missing or disconnected share sockets, wakes reconnecting
 * ones, and clears locally persisted shares confirmed revoked on the server.
 */
export const restoreWorkspaceShareEnrollments = async (
  deps: WorkspaceRestoreDeps,
): Promise<void> => {
  const { accountKey, enrollments, logger, serverUrl, userId } = deps;
  const owned = enrollments.getPersisted(accountKey);
  const ownedSet = new Set(owned);

  const serverShared =
    deps.personalDeviceId && deps.personalSharedWorkspacesProvider
      ? await deps
          .personalSharedWorkspacesProvider(deps.personalDeviceId, serverUrl)
          .catch((error) => {
            logger.warn('Failed to fetch server shared workspaces (non-fatal):', error);
            return undefined;
          })
      : undefined;
  if (!deps.isCurrentSession()) return;

  const serverSharedSet = new Set<string>(serverShared ?? []);
  const candidates: Array<{ source: 'legacy' | 'owned' | 'server'; workspaceId: string }> = [
    ...owned.map((workspaceId) => ({ source: 'owned' as const, workspaceId })),
    ...[...serverSharedSet]
      .filter((workspaceId) => !ownedSet.has(workspaceId))
      .map((workspaceId) => ({ source: 'server' as const, workspaceId })),
    ...enrollments
      .getLegacy()
      .filter((workspaceId) => !ownedSet.has(workspaceId) && !serverSharedSet.has(workspaceId))
      .map((workspaceId) => ({ source: 'legacy' as const, workspaceId })),
  ];

  for (const { source, workspaceId } of candidates) {
    if (!deps.isCurrentSession()) return;

    const existing = deps.getExistingClient(workspaceId);
    if (existing && existing.connectionStatus !== 'disconnected') {
      if (existing.connectionStatus === 'reconnecting') {
        existing.probeOrReconnect?.('workspace restore');
      }
      if (source === 'server') {
        enrollments.adoptLegacy(accountKey, workspaceId);
      }
      continue;
    }

    try {
      // Server-reported shares already come from this account's live
      // `sharedFromDeviceId` rows; local records still verify against the
      // workspace registry so a share revoked while offline never resurrects.
      if (source !== 'server' && !serverSharedSet.has(workspaceId)) {
        const identity = await deps.resolveWorkspaceDeviceIdentity(workspaceId);

        const registration = await deps.workspaceDeviceChecker?.(
          workspaceId,
          identity.deviceId,
          serverUrl,
        );
        if (!deps.isCurrentSession()) return;

        if (source === 'legacy') {
          if (!registration?.registered || !userId || registration.enrollerUserId !== userId) {
            logger.info(
              `Workspace share ${workspaceId} predates account scoping and is not this account's, leaving it untouched`,
            );
            continue;
          }
          enrollments.adoptLegacy(accountKey, workspaceId);
        } else if (registration?.registered === false) {
          logger.info(
            `Workspace share ${workspaceId} was revoked while offline, clearing local enrollment`,
          );
          enrollments.removePersisted(accountKey, workspaceId);
          continue;
        }
      }

      const token = await deps.workspaceTokenProvider?.(workspaceId, serverUrl);
      if (!deps.isCurrentSession()) return;
      if (!token) {
        logger.warn(`No connect token for workspace ${workspaceId}, skipping restore`);
        continue;
      }

      await deps.openWorkspaceClient(workspaceId, token);
      if (source === 'server') {
        enrollments.adoptLegacy(accountKey, workspaceId);
      }
      logger.info(`Restored workspace share connection: ${workspaceId}`);
    } catch (error) {
      // Degraded by design: keep the record and retry on the next connect
      // rather than silently dropping the share on a transient failure.
      logger.warn(`Failed to restore workspace share ${workspaceId} (non-fatal):`, error);
    }
  }
};
