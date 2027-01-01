import { describe, expect, it } from 'vitest';

import { systemPrompt } from '../systemRole';
import { MemoryApiName } from '../types';
import { isMemoryIdentifier, LegacyMemoryIdentifier, MemoryIdentifier, MemoryManifest } from '.';

describe('MemoryManifest', () => {
  /**
   * @example
   * Experience memory is retired: the model must not be able to write one, and the
   * system role must not advertise the API. Reads of existing rows stay untouched.
   */
  it('does not publish the retired experience write to the model', () => {
    const apiNames = MemoryManifest.api.map((api) => api.name);

    expect(apiNames.some((name) => name.toLowerCase().includes('experience'))).toBe(false);
    expect(systemPrompt.toLowerCase()).not.toContain('addexperiencememory');
  });

  /**
   * @example
   * Nor can the model search that layer: neither `layers` nor `topK` offer it, and the
   * system role no longer describes it.
   */
  it('does not offer the retired experience layer to search', () => {
    const search = MemoryManifest.api.find((api) => api.name === MemoryApiName.searchUserMemory);
    const params = search?.parameters as {
      properties: {
        layers: { items: { enum: string[] } };
        topK: { properties: Record<string, unknown> };
      };
    };

    expect(params.properties.layers.items.enum).not.toContain('experience');
    expect(Object.keys(params.properties.topK.properties)).not.toContain('experiences');
    expect(systemPrompt).not.toMatch(/experience layer/i);
  });

  /**
   * @example
   * "你是我的文案助理，以后你负责帮我整理文案" configures the current agent. User memory is
   * shared by every agent of the user, so the role must go to the agent's own config.
   */
  it('routes agent self-configuration to agent management instead of user memory', () => {
    const boundaries = systemPrompt.slice(
      systemPrompt.indexOf('<routing_boundaries>'),
      systemPrompt.indexOf('</routing_boundaries>'),
    );

    expect(boundaries).toContain('configure the current agent itself');
    expect(boundaries).toContain('你是我的文案助理');
    expect(boundaries).toContain('你的工作空间/工作目录');
    expect(boundaries).toContain('lobe-agent-management');
    expect(boundaries).toContain('**updatePrompt**');
    expect(boundaries).toContain('**updateAgent**');
    expect(boundaries).toContain('activateTools (lobe-activator)');
    // genuine user facts inside an assignment can still become memory
    expect(boundaries).toContain('genuine facts about the user');
  });

  /**
   * @example
   * One reply ran 500 memory searches, a rephrased query each time, and never
   * answered. The search API carries a per-operation budget so the runtime
   * rejects the calls past it, and the system role names the way out.
   */
  it('bounds how many memory searches one operation may run', () => {
    const search = MemoryManifest.api.find((api) => api.name === MemoryApiName.searchUserMemory);

    expect(search?.maxCallsPerOperation).toBe(20);
    expect(systemPrompt).toContain('Stop searching once two or three focused searches');
  });

  it('publishes update and remove for the context, preference and activity layers', () => {
    const byName = new Map(MemoryManifest.api.map((api) => [api.name, api]));

    for (const layer of ['Context', 'Preference', 'Activity']) {
      const update = byName.get(`update${layer}Memory`)?.parameters as {
        properties: { set: { properties: Record<string, unknown> } };
        required: string[];
      };
      const remove = byName.get(`remove${layer}Memory`)?.parameters as { required: string[] };

      expect(update.required).toEqual(['id', 'set']);
      expect(Object.keys(update.properties.set.properties)).toContain(`with${layer}`);
      expect(remove.required).toEqual(['id', 'reason']);
      expect(systemPrompt).toContain(`**update${layer}Memory**`);
      expect(systemPrompt).toContain(`**remove${layer}Memory**`);
    }
  });

  it('uses builtin-user-memory as identifier and recognizes the legacy id', () => {
    expect(MemoryIdentifier).toBe('builtin-user-memory');
    expect(MemoryManifest.identifier).toBe('builtin-user-memory');
    expect(LegacyMemoryIdentifier).toBe('lobe-user-memory');
    expect(isMemoryIdentifier('builtin-user-memory')).toBe(true);
    expect(isMemoryIdentifier('lobe-user-memory')).toBe(true);
    expect(isMemoryIdentifier('other')).toBe(false);
  });

  it('publishes paginated listUserMemories with required layer', () => {
    const list = MemoryManifest.api.find((api) => api.name === MemoryApiName.listUserMemories);
    const params = list?.parameters as {
      properties: Record<string, { enum?: string[] }>;
      required: string[];
    };

    expect(list?.maxCallsPerOperation).toBe(20);
    expect(params.required).toEqual(['layer']);
    expect(params.properties.layer.enum).toEqual(['activity', 'context', 'identity', 'preference']);
    expect(systemPrompt).toContain('**listUserMemories**');
  });

  it('documents layer ids on all remove*Memory and update*Memory parameters', () => {
    const byName = new Map(MemoryManifest.api.map((api) => [api.name, api]));

    for (const layer of ['Context', 'Preference', 'Activity', 'Identity']) {
      const lower = layer.toLowerCase();
      const remove = byName.get(`remove${layer}Memory`)?.parameters as {
        properties: { id: { description?: string }; reason: { description?: string } };
      };
      const update = byName.get(`update${layer}Memory`)?.parameters as {
        properties: { id: { description?: string } };
      };

      expect(remove.properties.id.description).toContain(`${lower} id`);
      expect(remove.properties.id.description).toContain('listUserMemories');
      expect(remove.properties.id.description).toContain('not the base memoryId');
      expect(remove.properties.reason.description).toBeTruthy();
      expect(update.properties.id.description).toContain(`${lower} id`);
      expect(update.properties.id.description).toContain('listUserMemories');
    }
  });

  it('publishes a manifest entry for every API name', () => {
    expect(MemoryManifest.api.map((api) => api.name).sort()).toEqual(
      Object.values(MemoryApiName).sort(),
    );
  });

  it('records explicit requests before the relevance gate applies', () => {
    const section = (tag: string) =>
      systemPrompt.slice(systemPrompt.indexOf(`\n<${tag}>\n`), systemPrompt.indexOf(`</${tag}>`));
    const explicit = section('explicit_requests');
    const gate = section('worth_remembering');

    expect(explicit).toContain('<worth_remembering> does not apply');
    expect(explicit).toContain('Only secrets');
    expect(gate).toContain('For everything the user did not ask you to remember');
    expect(gate).toContain('would knowing this change the answer');
    expect(gate).toContain('cannot be looked up elsewhere');
    expect(systemPrompt.indexOf('\n<explicit_requests>\n')).toBeLessThan(
      systemPrompt.indexOf('\n<worth_remembering>\n'),
    );
  });
});
