import { DEFAULT_AGENT_CONFIG } from '@lobechat/const';
import { describe, expect, it } from 'vitest';

import {
  initialTurnDevice,
  pinnedTurnDevice,
  RequestedDeviceIgnoredError,
  type TurnSetupInput,
} from './turnSetup';

type AgentConfig = TurnSetupInput['agentConfig'];

const agent = (agencyConfig?: AgentConfig['agencyConfig']): AgentConfig => ({
  ...DEFAULT_AGENT_CONFIG,
  agencyConfig,
  id: 'agent',
  slug: null,
  userId: 'user',
  visibility: 'private',
  workspaceId: null,
});

describe('device selection shared by admission, setup and recovery', () => {
  const fixed = agent({
    boundDeviceId: 'enrolled',
    executionTarget: 'device',
    executionTargetSelectionPolicy: 'fixed',
  });

  it('honors a personal request but ignores a preference outside a fixed workspace target', () => {
    expect(initialTurnDevice(undefined, fixed, 'other', true)).toEqual({
      effectiveRequestedDeviceId: 'other',
      isFixedDeviceTarget: false,
      isFixedExecutionTargetSelection: false,
      topicBoundDeviceId: 'other',
    });
    expect(initialTurnDevice('workspace', fixed, 'other')).toEqual({
      effectiveRequestedDeviceId: undefined,
      isFixedDeviceTarget: true,
      isFixedExecutionTargetSelection: true,
      topicBoundDeviceId: 'enrolled',
    });
  });

  it('rejects the wrong required device but honors an exact fixed target', () => {
    expect(initialTurnDevice('workspace', fixed, 'enrolled', true).topicBoundDeviceId).toBe(
      'enrolled',
    );
    expect(() => initialTurnDevice('workspace', fixed, 'other', true)).toThrow(
      new RequestedDeviceIgnoredError('other'),
    );
  });

  it('keeps a requested device when an older config disabled agent mode', () => {
    const legacy = { ...agent(), chatConfig: { enableAgentMode: false } };
    expect(initialTurnDevice(undefined, legacy, 'other', true).topicBoundDeviceId).toBe('other');
  });

  it.each([
    { label: 'default target', expected: 'prior' },
    { label: 'automatic selection', auto: true, expected: undefined },
    { label: 'explicit pin on auto', auto: true, pinned: true, expected: 'prior' },
    { label: 'fixed workspace target', fixedTarget: true, expected: undefined },
    { label: 'caller overrides the pin', requested: 'other', expected: undefined },
    { label: 'project directory', directory: 'dir', expected: undefined },
    { label: 'unavailable topic', unavailable: true, expected: undefined },
    { label: 'no bound device', unbound: true, expected: undefined },
  ])('resolves a reused topic with $label', (row) => {
    const existing = {
      metadata: {
        boundDeviceId: row.unbound ? undefined : 'prior',
        deviceBindingPinned: row.pinned,
      },
      projectWorkingDirectoryId: row.directory,
    } as TurnSetupInput['reusedTopic'];
    expect(
      pinnedTurnDevice(
        existing,
        !row.unavailable,
        agent(row.auto ? { executionTarget: 'auto' } : {}),
        row.requested,
        !!row.fixedTarget,
      ),
    ).toBe(row.expected);
  });
});
