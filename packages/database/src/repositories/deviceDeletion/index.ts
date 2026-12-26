import { inArray } from 'drizzle-orm';

import { DeviceModel } from '../../models/device';
import type { DeviceItem } from '../../schemas';
import { environmentInstances, projectEnvironments } from '../../schemas';
import type { LobeChatDatabase } from '../../type';

/**
 * Removing a device together with the environment instances that live on it.
 *
 * An instance's `device_id` is `ON DELETE RESTRICT`, and a device-kind instance
 * cannot exist without one, so a leftover instance (a project folder bound on
 * that machine, or a half-saved environment) would otherwise fail the delete
 * with a foreign-key error the user cannot act on. The folders themselves stay
 * on the machine; only the server's record of them goes, the same way
 * `project_working_directories.device_id` is set null. A project that picked
 * one of these instances as its default chooses again.
 *
 * Authorization of the device itself stays with the caller (the router): the
 * instances are cleared because the device the caller may remove carries them,
 * whoever owns their environment.
 */
export class DeviceDeletionRepository {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /** Remove the caller's PERSONAL device. Returns the removed rows. */
  deletePersonalDevice = async (deviceId: string): Promise<DeviceItem[]> =>
    this.db.transaction(async (tx) => {
      const devices = new DeviceModel(tx, this.userId, this.workspaceId);
      const ids = await devices.lockPersonalDeviceRows(deviceId);
      if (ids.length === 0) return [];
      await DeviceDeletionRepository.clearInstances(tx, ids);
      return devices.delete(deviceId);
    });

  /** Remove a WORKSPACE device. Returns the removed rows, or `undefined` without a workspace. */
  deleteWorkspaceDevice = async (deviceId: string): Promise<DeviceItem[] | undefined> => {
    if (!this.workspaceId) return;
    return this.db.transaction(async (tx) => {
      const devices = new DeviceModel(tx, this.userId, this.workspaceId);
      const ids = await devices.lockWorkspaceDeviceRows(deviceId);
      if (ids.length === 0) return [];
      await DeviceDeletionRepository.clearInstances(tx, ids);
      return devices.deleteWorkspaceDevice(deviceId);
    });
  };

  private static async clearInstances(db: LobeChatDatabase, deviceIds: string[]) {
    const instances = await db
      .select({ id: environmentInstances.id })
      .from(environmentInstances)
      .where(inArray(environmentInstances.deviceId, deviceIds));
    if (instances.length === 0) return;
    const instanceIds = instances.map((row) => row.id);

    // A project link may name one of them as its default, through a RESTRICT
    // foreign key on (environment, instance).
    await db
      .update(projectEnvironments)
      .set({ defaultInstanceId: null, updatedAt: new Date() })
      .where(inArray(projectEnvironments.defaultInstanceId, instanceIds));
    await db.delete(environmentInstances).where(inArray(environmentInstances.id, instanceIds));
  }
}
