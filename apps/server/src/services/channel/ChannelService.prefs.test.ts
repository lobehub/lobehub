// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { ChannelService } from './ChannelService';

const { afterTasks, notifyUsers } = vi.hoisted(() => ({
  afterTasks: [] as (() => unknown)[],
  notifyUsers: vi.fn(async () => {}),
}));
vi.mock('@/server/services/user/notify', () => ({ notifyUsers }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  after: (task: () => unknown) => afterTasks.push(task),
}));
vi.mock('@/database/repositories/channel', async (original) => ({
  ...(await original<object>()),
  ChannelRepository: class {},
}));
vi.mock('@/database/models/device', () => ({ DeviceModel: class {} }));
vi.mock('@/server/services/agent', () => ({ AgentService: class {} }));
vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: {} }));
vi.mock('@/server/services/file', () => ({ FileService: class {} }));
vi.mock('./ChannelCoordinator', () => ({ ChannelCoordinator: class {} }));

describe('ChannelService.prefsChanged', () => {
  it("tells only the caller's own clients, after the response", async () => {
    const service = new ChannelService({} as never, 'user-1', 'ws-1');

    service.prefsChanged();
    // Nothing goes out before the response is sent.
    expect(notifyUsers).not.toHaveBeenCalled();

    await Promise.all(afterTasks.map((task) => task()));
    expect(notifyUsers).toHaveBeenCalledWith('channel_prefs', ['user-1']);
  });
});
