import { describe, expect, it } from 'vitest';

import { AgentManagementManifest } from './manifest';
import { resolveAgentManagementManifest } from './resolveManifest';
import { systemPrompt, systemPromptWithoutCallAgent } from './systemRole';
import { AgentManagementApiName } from './types';

const apiNames = (manifest: { api: { name: string }[] }) => manifest.api.map((a) => a.name);

describe('resolveAgentManagementManifest', () => {
  it('returns the full static manifest in a normal (non-sub-agent) turn', () => {
    const result = resolveAgentManagementManifest({ scope: 'main' });

    // identical reference — no trimming, no clone
    expect(result).toBe(AgentManagementManifest);
    expect(apiNames(result!)).toContain(AgentManagementApiName.callAgent);
    expect(result!.systemRole).toBe(systemPrompt);
  });

  it('returns the full manifest when no context signals are set', () => {
    expect(resolveAgentManagementManifest({})).toBe(AgentManagementManifest);
  });

  // Agent avatars no longer carry a background color, so the model must not be offered one.
  it('does not let the model pass an avatar background color', () => {
    const schemaOf = (name: string) =>
      JSON.stringify(AgentManagementManifest.api.find((a) => a.name === name)?.parameters);
    expect(schemaOf(AgentManagementApiName.createAgent)).not.toContain('backgroundColor');
    expect(schemaOf(AgentManagementApiName.updateAgent)).not.toContain('backgroundColor');
    expect(systemPrompt).not.toContain('backgroundColor');
  });

  // `title` was offered as the "display name", so renaming an agent replaced its role.
  it('offers the name and the role as two fields', () => {
    const parametersOf = (name: string) =>
      AgentManagementManifest.api.find((a) => a.name === name)!.parameters as any;
    const created = parametersOf(AgentManagementApiName.createAgent);
    const updatedMeta = parametersOf(AgentManagementApiName.updateAgent).properties.meta;

    for (const { properties } of [created, updatedMeta]) {
      expect(properties.name.description).toContain('personal name');
      expect(properties.title.description).toContain('role');
      expect(properties.title.description).not.toMatch(/display name/i);
    }
    expect(created.required).toEqual(['title']);
    expect(systemPrompt).toContain('`updateAgent` with `meta.name` for the name');
  });

  // "Fill in the card" used to be an example of a `profile` write, so agents wrote
  // `profile` alone and reported the whole page as complete.
  it('sends a request to complete the character card to the whole-page checklist', () => {
    const line = systemPrompt.split('\n').find((text) => text.includes('把角色卡补齐'));
    expect(line).toContain('"Accepting the whole page"');
    expect(line).toMatch(
      /speaking style, 「回复中」 text, opening message and questions, and emoji packs/,
    );
  });

  // installPlugin(source: 'market') needs an identifier the model can only get
  // from a marketplace search; without one it guessed ids.
  it('pairs market installPlugin with searchMarketTools', () => {
    const names = apiNames(AgentManagementManifest);
    expect(names).toContain(AgentManagementApiName.searchMarketTools);
    expect(names).toContain(AgentManagementApiName.installPlugin);
  });

  it('advertises only the callAgent params every runtime honors', () => {
    const callAgent = AgentManagementManifest.api.find(
      (api) => api.name === AgentManagementApiName.callAgent,
    )!;

    // The manifest is shared with the client runtime, whose inline `callAgent`
    // path has no thread title or per-call timeout to honor. Advertising
    // `taskTitle` / `timeout` would promise behavior only the server deferred
    // path keeps, so they must not appear in the shared schema.
    expect(Object.keys(callAgent.parameters.properties ?? {}).sort()).toEqual([
      'agentId',
      'instruction',
      'skipCallSupervisor',
    ]);
  });

  it('hides callAgent in both api and systemRole inside a sub-agent run', () => {
    const result = resolveAgentManagementManifest({ isSubAgent: true, scope: 'main' })!;

    const names = apiNames(result);
    expect(names).not.toContain(AgentManagementApiName.callAgent);
    // the rest of agent-management stays available
    expect(names).toContain(AgentManagementApiName.createAgent);
    expect(names).toContain(AgentManagementApiName.searchAgent);
    expect(names).toContain(AgentManagementApiName.searchMarketTools);
    expect(names).toContain(AgentManagementApiName.getAgentDetail);
    // exactly one API removed
    expect(names).toHaveLength(AgentManagementManifest.api.length - 1);

    // systemRole is rewritten so the prompt no longer instructs the hidden tool
    expect(result.systemRole).toBe(systemPromptWithoutCallAgent);
    expect(result.systemRole).toContain('subagent_context');

    // non-api fields preserved
    expect(result.identifier).toBe(AgentManagementManifest.identifier);
  });
});

describe('systemPromptWithoutCallAgent', () => {
  it('never instructs the model to use callAgent', () => {
    // The only allowed mention is the sub-agent note explaining that the tool
    // does not exist in this context.
    const withoutNote = systemPromptWithoutCallAgent.replace(
      /<subagent_context>[\S\s]*?<\/subagent_context>/,
      '',
    );
    // Not just the API name — natural-language dispatch instructions
    // ("call the agent", "test with sample tasks") must go too, since testing
    // or calling an agent is exactly what a sub-agent cannot do.
    for (const phrase of [
      'callAgent',
      'Call agent',
      'Call the agent',
      'call it',
      'Calling Agents',
      'When calling agents',
      'Before calling an agent',
      'Test the agent',
      'Test with sample',
      'Test and Iterate',
      'execution_guide',
    ]) {
      expect(withoutNote).not.toContain(phrase);
    }
  });

  it('keeps the non-dispatch guidance intact', () => {
    for (const section of [
      'core_capabilities',
      'context_injection',
      'self_management',
      'agent_creation_guide',
      'search_guide',
      'workflow_patterns',
      'best_practices',
    ]) {
      expect(systemPromptWithoutCallAgent).toContain(`<${section}>`);
    }
  });
});

describe('agent self-configuration', () => {
  /**
   * @example
   * The activator lists this tool by `meta.description`, so a model told
   * "你是我的文案助理" must be able to find it as the place to configure itself,
   * and the system role must send the role there instead of to user memory.
   */
  it('advertises self-configuration for role assignments', () => {
    expect(AgentManagementManifest.meta.description).toContain('your own system prompt');
    expect(systemPrompt).toContain('**Role assignments are self-configuration**');
    expect(systemPrompt).toContain('你是我的文案助理');
    expect(systemPromptWithoutCallAgent).toContain('**Role assignments are self-configuration**');
  });
});
