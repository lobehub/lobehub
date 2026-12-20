// @vitest-environment happy-dom
import type { LoopAction } from '@lobechat/types';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LoopClient } from '@/services/agentLoop';

import LoopApproval from './LoopApproval';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/libs/next/dynamic', () => ({ default: () => () => null }));

const fixture = {
  actionId: 'local-operation',
  argsDigest: 'c'.repeat(64),
  arguments: '{}',
  callId: 'c',
  deadlineMs: Date.now() + 60_000,
  executor: 'device',
  name: 'lobe-local-system____listLocalFiles____builtin',
  status: 'pending',
  target: 'registered device',
  version: 3,
} satisfies LoopAction;

describe('device approval', () => {
  afterEach(cleanup);
  const card = (action: LoopAction, decide = vi.fn()) => (
    <LoopApproval
      action={action}
      client={{ decide } as unknown as LoopClient}
      onSettled={vi.fn()}
    />
  );
  const button = () =>
    screen.getByRole('button', { name: 'loop.action.approve' }) as HTMLButtonElement;

  it('does not approve the stream-only version and sends the version with a confirmed directory', async () => {
    const decide = vi.fn();
    const { rerender } = render(card(fixture, decide));
    expect(screen.getByRole('status').textContent).toBe('loop.action.directoryLoading');
    expect(button().disabled).toBe(true);
    fireEvent.click(button());
    expect(decide).not.toHaveBeenCalled();
    const action = { ...fixture, version: 5, workingDirectory: '/projects/<docs> & files' };
    rerender(card(action, decide));
    expect(screen.getByRole('status').textContent).toContain(action.workingDirectory);
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith(action.actionId, {
        commandId: expect.any(String),
        decision: 'approve',
        version: 5,
      }),
    );
  });

  it('distinguishes an unbound directory and leaves unrelated tools alone', () => {
    const { rerender } = render(card({ ...fixture, workingDirectory: null }));
    expect(screen.getByRole('status').textContent).toBe('loop.action.directoryDefault');
    expect(button().disabled).toBe(false);
    rerender(card({ ...fixture, name: 'sample____write____mcp' }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(button().disabled).toBe(false);
  });
});
