import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import { INBOX_SESSION_ID } from '@lobechat/const';
import type { SidebarAgentItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  resolveAgentManagedDeviceVisibility,
  resolvePostBindAgentUrl,
  selectBindableAgents,
} from './helpers';

const item = (id: string, extra: Partial<SidebarAgentItem> = {}): SidebarAgentItem =>
  ({
    id,
    pinned: false,
    title: id,
    type: 'agent',
    updatedAt: new Date('2026-12-07T00:00:00Z'),
    ...extra,
  }) as SidebarAgentItem;

describe('selectBindableAgents', () => {
  it('keeps inbox, regular, and external CLI agents while dropping groups, agent-builder, duplicates, and excluded ids', () => {
    const list: SidebarAgentItem[] = [
      item('inbox-1', { slug: INBOX_SESSION_ID }),
      item('group-1', { type: 'group' }),
      item('builder-1', { slug: BUILTIN_AGENT_SLUGS.agentBuilder }),
      item('agent-regular'),
      item('agent-regular'),
      item('agent-cc', { heterogeneousType: 'claude-code' }),
      item('agent-already-bound'),
    ];

    const selected = selectBindableAgents(list, new Set(['agent-already-bound']));
    expect(selected.map((a) => a.id)).toEqual(['inbox-1', 'agent-regular', 'agent-cc']);
  });
});

describe('resolvePostBindAgentUrl', () => {
  it('routes regular agents directly to their chat page', () => {
    expect(resolvePostBindAgentUrl({ heterogeneousType: null, id: 'agt_1' })).toBe('/agent/agt_1');
    expect(resolvePostBindAgentUrl({ id: 'agt_2' })).toBe('/agent/agt_2');
  });

  it('routes external CLI agents to their execution environment page for CLI check/install', () => {
    expect(resolvePostBindAgentUrl({ heterogeneousType: 'claude-code', id: 'agt_cc' })).toBe(
      '/agent/agt_cc/environment',
    );
    expect(resolvePostBindAgentUrl({ heterogeneousType: 'codex', id: 'agt_codex' })).toBe(
      '/agent/agt_codex/environment',
    );
  });
});

describe('resolveAgentManagedDeviceVisibility', () => {
  it('returns undefined for personal agents', () => {
    expect(
      resolveAgentManagedDeviceVisibility({
        agentVisibility: 'private',
        canManageAgent: true,
        isWorkspaceAgent: false,
      }),
    ).toBeUndefined();
  });

  it('uses public for a manager configuring a published workspace agent', () => {
    expect(
      resolveAgentManagedDeviceVisibility({
        agentVisibility: 'public',
        canManageAgent: true,
        isWorkspaceAgent: true,
      }),
    ).toBe('public');
  });

  it('uses private when a manager creates the machine for their own environment', () => {
    expect(
      resolveAgentManagedDeviceVisibility({
        agentVisibility: 'public',
        canManageAgent: true,
        isWorkspaceAgent: true,
        scope: 'self',
      }),
    ).toBe('private');
  });

  it('uses private for a private workspace agent or a member-only override', () => {
    expect(
      resolveAgentManagedDeviceVisibility({
        agentVisibility: 'private',
        canManageAgent: true,
        isWorkspaceAgent: true,
      }),
    ).toBe('private');
    expect(
      resolveAgentManagedDeviceVisibility({
        agentVisibility: 'public',
        canManageAgent: false,
        isWorkspaceAgent: true,
      }),
    ).toBe('private');
  });
});
