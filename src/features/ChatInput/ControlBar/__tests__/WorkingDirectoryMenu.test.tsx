import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { localFileService } from '@/services/electron/localFileService';

import { WorkingDirectoryMenu } from '../WorkingDirectoryMenu';

/** Every id this desktop is registered under; empty on the web. */
const localMachine = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock('@/hooks/useLocalMachineDeviceIds', () => ({
  useLocalMachineDeviceIds: () => localMachine.ids,
}));

vi.mock('@/store/device', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/store/device')>();
  // One reference: the store re-renders on every new one.
  const recents = [{ path: '/work/beta' }];
  return {
    ...actual,
    deviceSelectors: {
      ...actual.deviceSelectors,
      getDeviceWorkingDirs: () => () => recents,
    },
  };
});

const openMenu = async (targetDeviceId: string) => {
  render(
    <WorkingDirectoryMenu isLocalDevice={false} targetDeviceId={targetDeviceId} onPick={vi.fn()} />,
  );
  fireEvent.click(screen.getByText('workingDirectory.unselected'));
  await screen.findByText('/work/beta');
};

const openButton = () => screen.queryByLabelText(/workingDirectory\.openIn/);

describe('WorkingDirectoryMenu', () => {
  beforeEach(() => {
    localMachine.ids = ['my-personal-id', 'my-workspace-id'];
  });

  it('opens a recent folder of this machine when a workspace lists it under another id', async () => {
    const openLocalFolder = vi
      .spyOn(localFileService, 'openLocalFolder')
      .mockResolvedValue({ success: true });
    await openMenu('my-workspace-id');

    fireEvent.click(openButton()!);

    expect(openLocalFolder).toHaveBeenCalledExactlyOnceWith({
      isDirectory: true,
      path: '/work/beta',
    });
  });

  it('offers nothing for a recent folder of another machine', async () => {
    await openMenu('someone-else');

    expect(openButton()).not.toBeInTheDocument();
  });
});
