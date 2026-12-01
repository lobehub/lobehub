import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openCreateWorkspaceModal } from './createWorkspaceModal';

const createModalMock = vi.hoisted(() => vi.fn());

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createModal: createModalMock,
}));

// The form's submit flow has its own test; this one only covers the wiring that
// lets the dialog dismiss itself.
vi.mock('@/services/adminConsole', () => ({ adminConsoleService: {} }));

const modalInstance = () => ({
  close: vi.fn(),
  destroy: vi.fn(),
  setCanDismissByClickOutside: vi.fn(),
  update: vi.fn(),
});

type ContentProps = { onClose: () => void; onCreated: () => Promise<unknown> | void };

const configOf = (call: unknown) =>
  call as {
    content: ReactElement<ContentProps>;
    footer: unknown;
    title: string;
  };

describe('openCreateWorkspaceModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('closes its own dialog when the form reports the workspace was created', () => {
    const instance = modalInstance();
    createModalMock.mockReturnValue(instance);
    const onCreated = vi.fn();

    expect(openCreateWorkspaceModal({ onCreated })).toBe(instance);

    const config = configOf(createModalMock.mock.calls.at(-1)![0]);

    // The form owns the confirm button, so the dialog carries no footer of its own.
    expect(config.footer).toBeNull();
    expect(config.title).toBe('workspaces.createTitle');
    expect(config.content.props.onCreated).toBe(onCreated);

    // The regression: the dialog outlived a successful create because nothing
    // held the instance that could dismiss it. Closing takes the same path as
    // the header ✕ / Esc, so the host still owns the unmount after the exit
    // transition.
    config.content.props.onClose();
    expect(instance.close).toHaveBeenCalledTimes(1);
    expect(instance.destroy).not.toHaveBeenCalled();
  });

  it('gives each dialog its own close, so two open forms cannot dismiss each other', () => {
    const first = modalInstance();
    const second = modalInstance();
    createModalMock.mockReturnValueOnce(first).mockReturnValueOnce(second);

    openCreateWorkspaceModal({ onCreated: vi.fn() });
    openCreateWorkspaceModal({ onCreated: vi.fn() });

    const [firstConfig, secondConfig] = createModalMock.mock.calls.map((call) => configOf(call[0]));

    firstConfig.content.props.onClose();
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.close).not.toHaveBeenCalled();

    secondConfig.content.props.onClose();
    expect(second.close).toHaveBeenCalledTimes(1);
  });
});
