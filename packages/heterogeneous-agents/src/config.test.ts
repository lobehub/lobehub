import { describe, expect, it } from 'vitest';

import {
  buildHeterogeneousAgentAuthRequiredError,
  buildHeterogeneousAgentCliNotFoundError,
  getHeterogeneousAgentConfig,
  getHeterogeneousAgentSteerCapability,
  getHeterogeneousAgentUpdate,
  isExternalAgentType,
  isHeterogeneousAgentAuthRequired,
  resolveHeterogeneousAgentCommand,
  usesHeterogeneousAgentSystemRole,
} from './config';
import { getHeterogeneousTypeLabel } from './labels';

describe('heterogeneous agent config', () => {
  it('resolves how an agent CLI updates, only for agents that offer it', () => {
    expect(getHeterogeneousAgentUpdate('claude-code')).toEqual({
      commands: ['claude update', 'brew upgrade --cask claude-code'],
      npmPackage: '@anthropic-ai/claude-code',
      selfUpdateArgs: ['update'],
    });
    expect(getHeterogeneousAgentUpdate('codex')).toBeUndefined();
    expect(getHeterogeneousAgentUpdate('unknown')).toBeUndefined();
  });

  it('resolves Copilot descriptor metadata by type', () => {
    expect(getHeterogeneousAgentConfig('copilot')).toMatchObject({
      auth: { signInCommand: 'copilot login' },
      defaultCommand: 'copilot',
      install: {
        commands: [
          'curl -fsSL https://gh.io/copilot-install | bash',
          'npm install -g @github/copilot',
        ],
        docsUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
      },
      title: 'GitHub Copilot',
      type: 'copilot',
    });
  });

  it('resolves commands from descriptors and fails loudly for unknown types', () => {
    expect(resolveHeterogeneousAgentCommand('claude-code')).toBe('claude');
    expect(resolveHeterogeneousAgentCommand('copilot')).toBe('copilot');
    expect(resolveHeterogeneousAgentCommand('claude-code', ' claude-beta ')).toBe('claude-beta');
    expect(() => resolveHeterogeneousAgentCommand('unknown-agent')).toThrow(
      'Unknown local heterogeneous agent type: "unknown-agent"',
    );
  });

  it('builds auth guidance from descriptor metadata', () => {
    expect(isHeterogeneousAgentAuthRequired('amp', 'Please log in before continuing')).toBe(true);
    expect(isHeterogeneousAgentAuthRequired('trae', 'Please sign in before continuing')).toBe(true);
    expect(buildHeterogeneousAgentAuthRequiredError({ agentType: 'amp' })).toMatchObject({
      agentType: 'amp',
      code: 'auth_required',
      command: 'amp',
      docsUrl: 'https://ampcode.com/manual',
      message: 'Amp could not authenticate. Run `amp login` or configure AMP_API_KEY, then retry.',
    });
    expect(isHeterogeneousAgentAuthRequired('kimi-code', 'No model configured')).toBe(true);
    expect(buildHeterogeneousAgentAuthRequiredError({ agentType: 'kimi-code' })).toMatchObject({
      agentType: 'kimi-code',
      code: 'auth_required',
      command: 'kimi',
      message: 'Kimi Code could not authenticate. Run `kimi`, use `/login`, then retry.',
    });
    expect(isHeterogeneousAgentAuthRequired('devin', 'Run devin auth login to continue')).toBe(
      true,
    );
    expect(buildHeterogeneousAgentAuthRequiredError({ agentType: 'devin' })).toMatchObject({
      command: 'devin',
      message: 'Devin could not authenticate. Run `devin auth login`, then retry.',
    });
    for (const detail of [
      'Authentication required',
      'Failed to open browser for login. Please visit: https://cursor.com/loginDeepControl',
      'ACP request failed (authenticate): Invalid params',
      'ACP request timed out: authenticate',
    ])
      expect(isHeterogeneousAgentAuthRequired('cursor', detail)).toBe(true);
    expect(isHeterogeneousAgentAuthRequired('cursor', 'ACP request failed (session/new)')).toBe(
      false,
    );
    expect(buildHeterogeneousAgentAuthRequiredError({ agentType: 'cursor' })).toMatchObject({
      command: 'agent',
      docsUrl: 'https://cursor.com/docs/cli/installation',
      message: 'Cursor could not authenticate. Run `agent login`, then retry.',
    });
    expect(isHeterogeneousAgentAuthRequired('droid', 'Authentication required')).toBe(true);
    expect(buildHeterogeneousAgentAuthRequiredError({ agentType: 'droid' })).toMatchObject({
      command: 'droid',
      docsUrl: 'https://docs.factory.ai/cli/getting-started/quickstart',
      message:
        'Factory Droid could not authenticate. Run `droid` to sign in or configure FACTORY_API_KEY, then retry.',
    });
  });

  it('builds TRAE CLI installation guidance without duplicating the CLI suffix', () => {
    expect(buildHeterogeneousAgentCliNotFoundError({ agentType: 'trae' })).toMatchObject({
      agentType: 'trae',
      command: 'traecli',
      installCommands: [],
      message: 'TRAE CLI was not found. Install it and make sure `traecli` can be executed.',
    });
  });

  it('resolves display labels with safe fallbacks', () => {
    expect(getHeterogeneousTypeLabel('antigravity')).toBe('Antigravity');
    expect(getHeterogeneousTypeLabel('codebuddy')).toBe('CodeBuddy');
    expect(getHeterogeneousTypeLabel('copilot')).toBe('GitHub Copilot');
    expect(getHeterogeneousTypeLabel('hermes')).toBe('Hermes');
    expect(getHeterogeneousTypeLabel('future-runtime')).toBe('future-runtime');
    expect(getHeterogeneousTypeLabel('toString')).toBe('toString');
    expect(getHeterogeneousTypeLabel(null)).toBeUndefined();
    expect(getHeterogeneousTypeLabel()).toBeUndefined();
  });

  it('classifies local CLIs separately from remote platforms', () => {
    expect(isExternalAgentType('amp')).toBe(false);
    expect(isExternalAgentType('codebuddy')).toBe(false);
    expect(isExternalAgentType('droid')).toBe(false);
    expect(isExternalAgentType('devin')).toBe(false);
    expect(isExternalAgentType('opencode')).toBe(false);
    expect(isExternalAgentType('pi')).toBe(false);
    expect(isExternalAgentType('qoder')).toBe(false);
    expect(isExternalAgentType('trae')).toBe(false);
    expect(isExternalAgentType('openclaw')).toBe(true);
    expect(isExternalAgentType('hermes')).toBe(true);
  });

  it('applies the core instruction only where the agent appends it to its system prompt', () => {
    expect(usesHeterogeneousAgentSystemRole('claude-code')).toBe(true);
    expect(usesHeterogeneousAgentSystemRole('codex')).toBe(false);
    expect(usesHeterogeneousAgentSystemRole(undefined)).toBe(false);
  });

  it('classifies each agent harness steer capability', () => {
    expect(getHeterogeneousAgentSteerCapability(null)).toBe('supported');
    expect(getHeterogeneousAgentSteerCapability(undefined)).toBe('supported');
    expect(getHeterogeneousAgentSteerCapability('claude-code')).toBe('supported');
    expect(getHeterogeneousAgentSteerCapability('antigravity')).toBe('supported');
    expect(getHeterogeneousAgentSteerCapability('codex')).toBe('runtime');
    expect(getHeterogeneousAgentSteerCapability('devin')).toBe('runtime');
    expect(getHeterogeneousAgentSteerCapability('opencode')).toBe('unsupported');
    expect(getHeterogeneousAgentSteerCapability('qoder')).toBe('unsupported');
    expect(getHeterogeneousAgentSteerCapability('openclaw')).toBe('unsupported');
    expect(getHeterogeneousAgentSteerCapability('unknown')).toBe('unsupported');
  });
});
