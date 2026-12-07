import { describe, expect, it } from 'vitest';

import { AgentSkillsExecutor } from './client/executor';
import { AgentSkillsExecutionRuntime } from './ExecutionRuntime';
import { AgentSkillsManifest } from './manifest';
import { AgentSkillsApiName, AgentSkillsIdentifier } from './types';

describe('AgentSkillsManifest', () => {
  it('keeps the persisted identifier', () => {
    expect(AgentSkillsIdentifier).toBe('lobe-agent-skills');
    expect(AgentSkillsManifest.identifier).toBe(AgentSkillsIdentifier);
  });

  it('declares exactly one manifest entry per API', () => {
    expect(AgentSkillsManifest.api.map((api) => api.name).sort()).toEqual(
      Object.values(AgentSkillsApiName).sort(),
    );
  });

  it('runs on the server (no client-only executors)', () => {
    expect(AgentSkillsManifest.executors).toBeUndefined();
  });

  it('requires the full package on create', () => {
    const create = AgentSkillsManifest.api.find((api) => api.name === 'createSkill');
    expect(create?.parameters.required).toEqual(['name', 'description', 'body']);
    expect(Object.keys(create?.parameters.properties ?? {})).toContain('files');
  });

  it('has a runtime method and an executor method for every API', () => {
    const runtime = new AgentSkillsExecutionRuntime({} as never);
    const executor = new AgentSkillsExecutor(runtime);

    for (const apiName of Object.values(AgentSkillsApiName)) {
      expect(typeof (runtime as unknown as Record<string, unknown>)[apiName]).toBe('function');
      expect(executor.hasApi(apiName)).toBe(true);
      expect(typeof (executor as unknown as Record<string, unknown>)[apiName]).toBe('function');
    }
  });
});
