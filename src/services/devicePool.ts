import type {
  DevicePool,
  DevicePoolListItem,
  DevicePoolMember,
  DevicePoolStatus,
} from '@lobechat/types';

import { lambdaClient } from '@/libs/trpc/client';

/**
 * Device pools of the current scope (personal or workspace). Devices are named
 * by their gateway id (`DeviceListItem.deviceId`).
 */
class DevicePoolService {
  list = async (): Promise<DevicePoolListItem[]> => lambdaClient.devicePool.list.query();

  /** Every pool's status, keyed by pool id: one request for the whole list. */
  listStatuses = async (): Promise<Record<string, DevicePoolStatus>> =>
    lambdaClient.devicePool.listStatuses.query();

  create = async (params: { description?: string | null; name: string }): Promise<DevicePool> =>
    lambdaClient.devicePool.create.mutate(params);

  update = async (params: {
    description?: string | null;
    id: string;
    name?: string;
  }): Promise<DevicePool> => lambdaClient.devicePool.update.mutate(params);

  delete = async (id: string) => lambdaClient.devicePool.delete.mutate({ id });

  setMember = async (params: {
    deviceId: string;
    paused?: boolean;
    poolId: string;
    priority?: number;
  }): Promise<DevicePoolMember> => lambdaClient.devicePool.setMember.mutate(params);

  reorderMembers = async (poolId: string, deviceIds: string[]): Promise<DevicePoolMember[]> =>
    lambdaClient.devicePool.reorderMembers.mutate({ deviceIds, poolId });

  /** Remove a member by its row id: it works for a device the pool can no longer use too. */
  removeMember = async (poolId: string, memberId: string) =>
    lambdaClient.devicePool.removeMember.mutate({ memberId, poolId });
}

export const devicePoolService = new DevicePoolService();
