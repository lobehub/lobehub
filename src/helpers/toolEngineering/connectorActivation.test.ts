import { describe, expect, it } from 'vitest';

import type { ToolStoreState } from '@/store/tool/initialState';
import type { LobeAgentChatConfig } from '@/types/agent';

import {
  applyAgentConnectorActivation,
  getConnectorIdentifiers,
  getOptInConnectorIds,
  resolveAgentConnectorActivation,
} from './connectorActivation';

const toolState = {
  agentConnectors: {
    'agent-1': [
      {
        agentId: 'agent-1',
        identifier: 'agent-only-mcp',
        isEnabled: true,
        sourceType: 'custom',
        status: 'connected',
      },
    ],
  },
  agentSkillListMap: { all: [{ identifier: 'library-skill' }] },
  builtinSkills: [{ identifier: 'builtin-skill' }],
  builtinTools: [{ identifier: 'lobe-image-generation' }],
  composioServers: [{ identifier: 'gmail', status: 'active' }],
  connectors: [
    { identifier: 'custom-mcp', sourceType: 'custom', isEnabled: true, status: 'connected' },
    { identifier: 'lobe-image-generation' },
  ],
  installedPlugins: [{ identifier: 'community-mcp' }, { identifier: 'library-skill' }],
  lobehubSkillServers: [{ identifier: 'linear', status: 'connected' }],
} as unknown as ToolStoreState;

describe('getConnectorIdentifiers', () => {
  it('collects every connector source and leaves builtin tools and skills out', () => {
    expect(getConnectorIdentifiers(toolState).sort()).toEqual([
      'agent-only-mcp',
      'community-mcp',
      'custom-mcp',
      'gmail',
      'linear',
    ]);
  });

  it('leaves a CLI connector out: its switch lives in the agent plugins alone', () => {
    const withFeishu = {
      ...toolState,
      connectors: [
        ...(toolState.connectors ?? []),
        { identifier: 'feishu', isEnabled: true, sourceType: 'builtin', status: 'connected' },
      ],
    } as unknown as ToolStoreState;

    expect(getConnectorIdentifiers(withFeishu)).not.toContain('feishu');
  });
});

describe('resolveAgentConnectorActivation', () => {
  it('offers a new connection to ordinary agents without injecting it', () => {
    const { activation, offIds } = resolveAgentConnectorActivation({ plugins: [] }, [], toolState);
    expect(offIds).toEqual(['custom-mcp', 'agent-only-mcp']);
    expect(resolveAgentConnectorActivation({ id: 'agent-1' }, [], toolState).offIds).toEqual([
      'custom-mcp',
    ]);
    expect(activation.isAllowed('linear')).toBe(true);
    expect(activation.isInjected('linear')).toBe(false);
  });

  it('keeps a user-defined MCP off until the agent turns it on', () => {
    const untouched = resolveAgentConnectorActivation({ plugins: [] }, [], toolState);
    expect(untouched.activation.isAllowed('custom-mcp')).toBe(false);
    expect(untouched.offIds).toContain('custom-mcp');

    const turnedOn = resolveAgentConnectorActivation(
      { plugins: [{ identifier: 'custom-mcp', mode: 'auto' }] },
      [],
      toolState,
    );
    expect(turnedOn.activation.isAllowed('custom-mcp')).toBe(true);
    expect(turnedOn.offIds).not.toContain('custom-mcp');
  });

  it('keeps a legacy custom plugin off until the agent turns it on', () => {
    const state = {
      ...toolState,
      installedPlugins: [
        { identifier: 'community-mcp', type: 'plugin' },
        { identifier: 'legacy-custom', type: 'customPlugin' },
      ],
    } as unknown as ToolStoreState;

    expect(getOptInConnectorIds(state)).toEqual(['custom-mcp', 'legacy-custom']);
    expect(resolveAgentConnectorActivation({ plugins: [] }, [], state).offIds).toContain(
      'legacy-custom',
    );
    expect(
      resolveAgentConnectorActivation({ plugins: ['legacy-custom'] }, [], state).offIds,
    ).not.toContain('legacy-custom');
  });

  it('keeps pre-cutoff user-defined MCPs and legacy custom plugins on for pre-cutoff agents', () => {
    const state = {
      ...toolState,
      connectors: [
        {
          createdAt: '2026-11-20T00:00:00Z',
          identifier: 'legacy-mcp',
          isEnabled: true,
          sourceType: 'custom',
          status: 'connected',
        },
        {
          createdAt: '2026-12-07T00:00:00Z',
          identifier: 'new-mcp',
          isEnabled: true,
          sourceType: 'custom',
          status: 'connected',
        },
      ],
      installedPlugins: [{ identifier: 'legacy-custom', type: 'customPlugin' }],
    } as unknown as ToolStoreState;

    const legacyAgent = resolveAgentConnectorActivation(
      { createdAt: '2026-11-25T00:00:00Z', plugins: [] },
      [],
      state,
    );
    expect(legacyAgent.activation.isAllowed('legacy-mcp')).toBe(true);
    expect(legacyAgent.activation.isAllowed('legacy-custom')).toBe(true);
    expect(legacyAgent.activation.isAllowed('new-mcp')).toBe(false);
    expect(legacyAgent.offIds).toEqual(['new-mcp', 'agent-only-mcp']);

    const disabledOnLegacyAgent = resolveAgentConnectorActivation(
      {
        createdAt: '2026-11-25T00:00:00Z',
        plugins: [{ identifier: 'legacy-mcp', mode: 'disabled' }],
      },
      [],
      state,
    );
    expect(disabledOnLegacyAgent.activation.isAllowed('legacy-mcp')).toBe(false);

    const newAgent = resolveAgentConnectorActivation(
      { createdAt: '2026-12-07T00:00:00Z', plugins: [] },
      [],
      state,
    );
    expect(newAgent.activation.isAllowed('legacy-mcp')).toBe(false);
    expect(newAgent.activation.isAllowed('legacy-custom')).toBe(false);
  });

  it('leaves the connector an agent owns on by default', () => {
    expect(getOptInConnectorIds(toolState, 'agent-1')).toEqual(['custom-mcp']);
    expect(
      resolveAgentConnectorActivation({ id: 'agent-1' }, [], toolState).activation.isAllowed(
        'agent-only-mcp',
      ),
    ).toBe(true);
  });

  it('keeps another agent’s scoped connector out even when mentioned', () => {
    const { activation } = resolveAgentConnectorActivation(
      { id: 'agent-2' },
      ['agent-only-mcp'],
      toolState,
    );
    expect(activation.isAllowed('agent-only-mcp')).toBe(false);
    expect(activation.isInjected('agent-only-mcp')).toBe(false);
  });

  it('keeps a connector on for an auto entry and for one pinned before the switch', () => {
    const { offIds } = resolveAgentConnectorActivation(
      {
        plugins: [
          'gmail',
          { identifier: 'linear', mode: 'auto' },
          { identifier: 'custom-mcp', mode: 'disabled' },
        ],
      },
      [],
      toolState,
    );

    expect(offIds).not.toContain('gmail');
    expect(offIds).not.toContain('linear');
    expect(offIds).toContain('custom-mcp');
  });

  it('keeps a connector the turn mentions reachable even when it is off', () => {
    const { offIds } = resolveAgentConnectorActivation({ plugins: [] }, ['custom-mcp'], toolState);

    expect(offIds).not.toContain('custom-mcp');
  });
});

describe('applyAgentConnectorActivation', () => {
  it('leaves a connector that is on to the activator and keeps pinned tools and skills', () => {
    const connectors = resolveAgentConnectorActivation(
      { plugins: ['gmail', 'lobe-image-generation', 'library-skill'] },
      [],
      toolState,
    );

    expect(
      applyAgentConnectorActivation(
        ['gmail', 'lobe-image-generation', 'library-skill'],
        connectors,
      ),
    ).toEqual(['lobe-image-generation', 'library-skill']);
  });

  it('keeps an opted-in connector discoverable despite a legacy manual preference', () => {
    const chatConfig: LobeAgentChatConfig = { skillActivateMode: 'manual' };
    const connectors = resolveAgentConnectorActivation(
      {
        chatConfig,
        plugins: [{ identifier: 'linear', mode: 'auto' }],
      },
      [],
      toolState,
    );

    expect(connectors.offIds).not.toContain('linear');
    expect(applyAgentConnectorActivation(['linear'], connectors)).toEqual([]);
  });

  it('keeps a connector this turn mentions', () => {
    const connectors = resolveAgentConnectorActivation({ plugins: [] }, ['custom-mcp'], toolState);

    expect(applyAgentConnectorActivation(['custom-mcp'], connectors)).toEqual(['custom-mcp']);
  });
});
