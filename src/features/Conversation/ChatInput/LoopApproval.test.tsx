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

  it.each(['writeFile', 'editFile', 'moveFiles'])(
    'only approves a confirmed %s revision',
    async (api) => {
      const decide = vi.fn();
      const name = 'lobe-local-system____' + api + '____builtin';
      const action = { ...fixture, name, workingDirectory: '/projects' };
      const { rerender } = render(card(action, decide));
      expect(screen.getByText(`builtins.lobe-local-system.apiName.${api}`)).toBeTruthy();
      expect(button().disabled).toBe(true);
      expect(screen.getByRole('status').textContent).toContain(
        'loop.action.fileVersionUnavailable',
      );
      const resourceVersion = 'a'.repeat(64);
      rerender(card({ ...action, workingDirectory: null, resourceVersion }, decide));
      expect(button().disabled).toBe(true);
      rerender(card({ ...action, resourceVersion }, decide));
      expect(screen.getByRole('status').textContent).toContain(resourceVersion);
      fireEvent.click(button());
      await waitFor(() => expect(button().disabled).toBe(false));
      expect(decide).toHaveBeenCalledWith(action.actionId, {
        commandId: expect.any(String),
        decision: 'approve',
        resourceVersion,
        version: action.version,
      });
      const next = 'b'.repeat(64);
      rerender(card({ ...action, resourceVersion: next }, decide));
      fireEvent.click(button());
      await waitFor(() => expect(button().disabled).toBe(false));
      expect(decide.mock.calls[1][1].commandId).not.toBe(decide.mock.calls[0][1].commandId);
      expect(decide.mock.calls[1][1].resourceVersion).toBe(next);
      fireEvent.click(screen.getByRole('button', { name: 'loop.action.reject' }));
      await waitFor(() => expect(decide.mock.calls[2][1].decision).toBe('reject'));
      expect(decide.mock.calls[2][1]).not.toHaveProperty('resourceVersion');
    },
  );

  it('distinguishes an unbound directory and leaves unrelated tools alone', () => {
    const { rerender } = render(card({ ...fixture, workingDirectory: null }));
    expect(screen.getByRole('status').textContent).toBe('loop.action.directoryDefault');
    expect(button().disabled).toBe(false);
    rerender(card({ ...fixture, name: 'sample____write____mcp' }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(button().disabled).toBe(false);
  });
});
