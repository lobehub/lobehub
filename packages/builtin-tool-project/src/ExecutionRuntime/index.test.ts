import { describe, expect, it, vi } from 'vitest';

import type { ProjectToolService } from '../types';
import { applyEnvironmentEdit, ProjectExecutionRuntime, sameRepository } from './index';

const service = (overrides: Partial<ProjectToolService> = {}): ProjectToolService => ({
  addRunner: vi.fn(),
  getEnvironment: vi.fn(),
  listRunners: vi.fn(),
  removeRunner: vi.fn(),
  reorderRunners: vi.fn(),
  switchRunner: vi.fn(),
  switchToPersonalDevice: vi.fn(),
  updateEnvironment: vi.fn(),
  ...overrides,
});

describe('ProjectExecutionRuntime', () => {
  it('lists runners in order, marks the current one and the addable devices', async () => {
    const runtime = new ProjectExecutionRuntime(
      service({
        listRunners: vi.fn().mockResolvedValue({
          devices: [{ deviceId: 'dev-2', name: 'Studio', online: false, platform: 'darwin' }],
          runners: [
            {
              current: true,
              deviceId: 'dev-1',
              deviceName: 'Laptop',
              id: 'dir-1',
              kind: 'device',
              online: true,
              path: '/work/app',
              runnable: true,
            },
            { id: 'sandbox', kind: 'sandbox' },
          ],
        }),
      }),
    );

    const result = await runtime.listRunners();

    expect(result.success).toBe(true);
    expect(result.content).toContain('1. dir-1 · Laptop · online · /work/app ← this conversation');
    expect(result.content).toContain('2. sandbox · cloud sandbox');
    expect(result.content).toContain('- dev-2 · Studio (darwin) · offline');
  });

  it("says which addable devices are the user's own and which belong to colleagues", async () => {
    const runtime = new ProjectExecutionRuntime(
      service({
        listRunners: vi.fn().mockResolvedValue({
          devices: [
            {
              deviceId: 'mine',
              name: 'MBP 14',
              online: true,
              ownedByCaller: true,
              platform: 'darwin',
            },
            {
              deviceId: 'tj',
              name: 'M5 Max',
              online: true,
              ownedByCaller: false,
              ownerName: 'you',
              platform: 'darwin',
            },
          ],
          runners: [],
        }),
      }),
    );

    const result = await runtime.listRunners();

    expect(result.content).toContain("- mine · MBP 14 (darwin) · online · the user's own device");
    // A member whose display name is "you" still reads as someone else's device.
    expect(result.content).toContain(
      "- tj · M5 Max (darwin) · online · another member's device (owner: you)",
    );
  });

  it('refuses to remove the cloud sandbox without calling the service', async () => {
    const removeRunner = vi.fn();
    const result = await new ProjectExecutionRuntime(service({ removeRunner })).removeRunner({
      runnerId: 'sandbox',
    });

    expect(result.success).toBe(false);
    expect(removeRunner).not.toHaveBeenCalled();
  });

  it('turns a service error into a failed result the agent can read', async () => {
    const result = await new ProjectExecutionRuntime(
      service({ addRunner: vi.fn().mockRejectedValue(new Error('Working directory missing')) }),
    ).addRunner({ deviceId: 'dev-1', path: '/nope' });

    expect(result).toMatchObject({ content: 'Working directory missing', success: false });
  });
});

describe('ProjectExecutionRuntime.addRunner', () => {
  it('reports the place the new runner actually takes', async () => {
    const added = { deviceId: 'dev-1', id: 'dir-2', kind: 'device' as const, path: '/work/b' };
    const result = await new ProjectExecutionRuntime(
      service({
        addRunner: vi.fn().mockResolvedValue(added),
        listRunners: vi.fn().mockResolvedValue({
          devices: [],
          runners: [
            { deviceId: 'dev-1', id: 'dir-1', kind: 'device', path: '/work/a' },
            added,
            { id: 'sandbox', kind: 'sandbox' },
          ],
        }),
      }),
    ).addRunner({ deviceId: 'dev-1', path: '/work/b' });

    expect(result.success).toBe(true);
    expect(result.content).toContain('at position 2 of 3 in priority');
  });
});

describe('ProjectExecutionRuntime.switchRunner', () => {
  it('says the move takes effect from the next turn and marks the target', async () => {
    const result = await new ProjectExecutionRuntime(
      service({
        switchRunner: vi.fn().mockResolvedValue([
          { current: true, deviceId: 'dev-1', id: 'dir-1', kind: 'device', path: '/work/a' },
          {
            deviceId: 'dev-2',
            deviceName: 'Studio',
            id: 'dir-2',
            kind: 'device',
            path: '/work/b',
            pending: true,
          },
        ]),
      }),
    ).switchRunner({ runnerId: 'dir-2' });

    expect(result.success).toBe(true);
    expect(result.content).toContain('moves to Studio (/work/b) when its next turn starts');
    expect(result.content).toContain(
      'dir-2 · Studio · presence unknown · /work/b ← this conversation from its next turn',
    );
  });

  it('refuses the cloud sandbox without calling the service', async () => {
    const switchRunner = vi.fn();
    const result = await new ProjectExecutionRuntime(service({ switchRunner })).switchRunner({
      runnerId: 'sandbox',
    });

    expect(result.success).toBe(false);
    expect(switchRunner).not.toHaveBeenCalled();
  });
});

describe('ProjectExecutionRuntime personal devices', () => {
  it('marks a personal device as a switch target only, and where this conversation runs', async () => {
    const runtime = new ProjectExecutionRuntime(
      service({
        listRunners: vi.fn().mockResolvedValue({
          devices: [
            {
              deviceId: 'mbp',
              name: 'MBP 14',
              online: true,
              ownedByCaller: true,
              personal: true,
              platform: 'darwin',
            },
          ],
          personalDevice: {
            current: true,
            deviceId: 'mbp',
            deviceName: 'MBP 14',
            online: true,
            path: '/Users/me/work',
          },
          runners: [{ id: 'sandbox', kind: 'sandbox' }],
        }),
      }),
    );

    const result = await runtime.listRunners();

    expect(result.content).toContain(
      "- mbp · MBP 14 (darwin) · online · the user's own personal device, not shared into this workspace: switchToPersonalDevice only, not addRunner",
    );
    expect(result.content).toContain(
      'Personal device (this conversation only, not a project runner): MBP 14 · online · /Users/me/work ← this conversation runs here',
    );
  });

  it('says only this conversation moves, from its next turn', async () => {
    const switchToPersonalDevice = vi.fn().mockResolvedValue({
      deviceId: 'mbp',
      deviceName: 'MBP 14',
      path: '/Users/me/work',
      pending: true,
    });
    const runtime = new ProjectExecutionRuntime(service({ switchToPersonalDevice }));

    const result = await runtime.switchToPersonalDevice({
      deviceId: 'mbp',
      path: '/Users/me/work',
    });

    expect(switchToPersonalDevice).toHaveBeenCalledWith({
      deviceId: 'mbp',
      path: '/Users/me/work',
    });
    expect(result.success).toBe(true);
    expect(result.content).toContain('moves to MBP 14 (/Users/me/work) when its next turn starts');
    expect(result.content).toContain("the project's runners are unchanged");
  });

  it('turns a refusal into a failed result', async () => {
    const runtime = new ProjectExecutionRuntime(
      service({
        switchToPersonalDevice: vi.fn().mockRejectedValue(new Error('That device is offline')),
      }),
    );

    const result = await runtime.switchToPersonalDevice({ deviceId: 'mbp', path: '/x' });

    expect(result.success).toBe(false);
    expect(result.content).toBe('That device is offline');
  });
});

describe('applyEnvironmentEdit', () => {
  const stored = {
    bootstrapCommand: 'pnpm i',
    env: { REGION: 'us' },
    notes: 'needs docker',
    sources: [{ kind: 'git', ref: 'main', url: 'https://github.com/acme/app' }],
  };

  it('changes only the parts given and keeps variables', () => {
    expect(applyEnvironmentEdit(stored, { setupCommand: 'bun i' })).toEqual({
      ...stored,
      bootstrapCommand: 'bun i',
    });
  });

  it('clears setup and notes with an empty string', () => {
    const next = applyEnvironmentEdit(stored, { notes: '', setupCommand: '' });
    expect(next.bootstrapCommand).toBeUndefined();
    expect(next.notes).toBeUndefined();
  });

  it('removes, then adds repositories without duplicating a listed one', () => {
    const next = applyEnvironmentEdit(stored, {
      addRepositories: [
        { url: 'https://github.com/acme/app.git' },
        { ref: 'dev', url: 'https://github.com/acme/api' },
      ],
      removeRepositories: [],
    });
    expect(next.sources).toEqual([
      stored.sources[0],
      { kind: 'git', ref: 'dev', url: 'https://github.com/acme/api' },
    ]);
    expect(
      applyEnvironmentEdit(stored, { removeRepositories: ['https://github.com/ACME/app/'] })
        .sources,
    ).toEqual([]);
  });
});

describe('sameRepository', () => {
  it('ignores .git, trailing slash and case', () => {
    expect(sameRepository('https://github.com/a/b.git', 'https://GitHub.com/a/b/')).toBe(true);
    expect(sameRepository('https://github.com/a/b', 'https://github.com/a/c')).toBe(false);
  });
});
