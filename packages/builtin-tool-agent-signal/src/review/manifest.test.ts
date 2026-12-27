import { describe, expect, it } from 'vitest';

import { AGENT_SIGNAL_REVIEW_TOOL_API_NAMES } from '../shared/apiNames';
import { agentSignalReviewManifest } from './manifest';
import { systemPrompt } from './systemRole';

describe('agentSignalReviewManifest', () => {
  it('exposes resource + review tools under its stable identifier', () => {
    expect(agentSignalReviewManifest.identifier).toBe('agent-signal-review');
    expect(agentSignalReviewManifest.type).toBe('builtin');
    // Omitting `executors` defaults to server-only execution.
    expect((agentSignalReviewManifest as { executors?: string[] }).executors).toBeUndefined();
    expect(agentSignalReviewManifest.systemRole).toBeTruthy();

    const names = agentSignalReviewManifest.api.map((a) => a.name);
    expect(names).toEqual([...AGENT_SIGNAL_REVIEW_TOOL_API_NAMES]);
  });

  it('hands skill changes to the curator instead of writing them from a digest', () => {
    const names = agentSignalReviewManifest.api.map((a) => a.name);
    expect(names).toContain('requestSkillCuration');
    expect(names).not.toContain('createSkillIfAbsent');
    expect(names).not.toContain('replaceSkillContentCAS');
  });

  /** The prompt used to send the model to `getEvidenceDigest`, which was never registered. */
  it('names only tools that exist', () => {
    const names = agentSignalReviewManifest.api.map((a) => a.name);
    const mentioned =
      systemPrompt.match(
        /\b(?:get|list|read|create|refresh|supersede|close|record|request|write|replace)[A-Z]\w+/g,
      ) ?? [];
    expect(mentioned.length).toBeGreaterThan(0);
    for (const name of new Set(mentioned)) expect(names).toContain(name);
  });

  it('every tool api declares an object parameter schema with a description', () => {
    for (const api of agentSignalReviewManifest.api) {
      expect(api.parameters).toMatchObject({ type: 'object' });
      expect(api.description.length).toBeGreaterThan(0);
    }
  });
});
