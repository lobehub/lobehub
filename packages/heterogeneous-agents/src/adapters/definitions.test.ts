import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  LOCAL_HETEROGENEOUS_AGENT_TYPES,
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS,
  usesHeterogeneousAgentSystemRole,
  usesHeterogeneousSessionInitialModel,
} from '../config';
import { heteroAgentSupportsImageInput } from '../imageInput';
import { getHeterogeneousProviderBindingCapability } from '../providerBinding/resolveBinding';
import { getServerDefaultHeterogeneousAgentConfig } from '../providerBinding/serverDefault';
import { getHarnessDefinition, HARNESS_DEFINITIONS } from './definitions';
import { createAdapter, listAgentTypes } from './registry';
import type { HarnessDefinition } from './types';

const SRC = path.resolve(__dirname, '..');

/**
 * Capability tables derived from the definitions. A harness type literal here
 * means a per-harness fact was written outside its definition again.
 */
const DERIVED_FILES = [
  'adapters/definitions.ts',
  'adapters/registry.ts',
  'adapters/runtimes.ts',
  'config.ts',
  'imageInput.ts',
  'providerBinding/resolveBinding.ts',
  'providerBinding/serverDefault.ts',
];

describe('harness definitions', () => {
  it('defines each agent type once', () => {
    const types = HARNESS_DEFINITIONS.map(({ type }) => type);
    expect(new Set(types).size).toBe(types.length);
  });

  it('defines every local CLI type with an executable probe', () => {
    for (const type of LOCAL_HETEROGENEOUS_AGENT_TYPES) {
      expect(getHarnessDefinition(type)?.cliDetection, type).toBeDefined();
    }
  });

  it('defines every local protocol runtime', () => {
    for (const { type } of LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS) {
      expect(getHarnessDefinition(type), type).toBeDefined();
    }
  });

  it('registers an adapter for every definition and nothing else', () => {
    expect(listAgentTypes().toSorted()).toEqual(
      HARNESS_DEFINITIONS.map(({ type }) => type).toSorted(),
    );
  });

  /**
   * Behavioral counterpart of the source guard below: a table rebuilt from
   * `xDefinition.type` names no literal, so compare each lookup with the definition.
   */
  it.each(HARNESS_DEFINITIONS.map((definition) => [definition.type, definition] as const))(
    '%s capability lookups match its definition',
    (type, definition) => {
      const def: HarnessDefinition = definition;
      expect(heteroAgentSupportsImageInput(type)).toBe(def.imageInput);
      expect(usesHeterogeneousSessionInitialModel(type)).toBe(def.sessionInitialModel);
      expect(usesHeterogeneousAgentSystemRole(type)).toBe(!!def.appendsSystemPrompt);
      expect(getServerDefaultHeterogeneousAgentConfig(type)).toEqual(def.serverDefault);
      expect(getHeterogeneousProviderBindingCapability(type)?.protocols).toEqual(
        def.providerBinding?.protocols,
      );
      expect(createAdapter(type)).toBeDefined();
    },
  );

  it.each(DERIVED_FILES)('%s names no harness type', (file) => {
    const source = readFileSync(path.join(SRC, file), 'utf8');
    const literals = HARNESS_DEFINITIONS.map(({ type }) => type).filter((type) =>
      new RegExp(String.raw`['"\`]${type}['"\`]`).test(source),
    );
    expect(literals).toEqual([]);
  });

  /**
   * `resolveCliCommand.ts` still names harnesses in its well-known install paths, so it
   * cannot join `DERIVED_FILES`; it must still read CLI detection only from definitions.
   */
  it('keeps CLI detection out of spawn/resolveCliCommand.ts', () => {
    const source = readFileSync(path.join(SRC, 'spawn/resolveCliCommand.ts'), 'utf8');
    expect(source).not.toMatch(
      /\b(validateFlag|validateHelpArgs|validateHelpKeywords|validateKeywords|validatePattern|versionFlag)\??\s*:/,
    );
  });
});
