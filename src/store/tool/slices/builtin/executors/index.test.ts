import {
  DashboardApiName,
  DashboardIdentifier,
  LegacyDashboardIdentifier,
} from '@lobechat/builtin-tool-dashboard';
import { LobeAgentApiName, LobeAgentIdentifier } from '@lobechat/builtin-tool-lobe-agent';
import {
  LegacySkillsIdentifier,
  SkillsApiName,
  SkillsIdentifier,
} from '@lobechat/builtin-tool-skills';
import { describe, expect, it, vi } from 'vitest';

import {
  getApiNamesForIdentifier,
  getRegisteredIdentifiers,
  hasExecutor,
  invokeExecutor,
  registerBuiltinToolExecutors,
} from './index';

vi.hoisted(() => {
  const storage = new Map<string, string>();

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      clear: () => storage.clear(),
      getItem: (key: string) => storage.get(key) ?? null,
      key: (index: number) => Array.from(storage.keys())[index] ?? null,
      get length() {
        return storage.size;
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    },
  });
});

describe('builtin executor registry', () => {
  it('does not register executors as an import side effect', () => {
    expect(getRegisteredIdentifiers()).toEqual([]);
  });

  it('runs dashboard calls under the current and the pre-rename identifier', async () => {
    await registerBuiltinToolExecutors();

    for (const identifier of [DashboardIdentifier, LegacyDashboardIdentifier]) {
      await expect(hasExecutor(identifier, DashboardApiName.createDashboard)).resolves.toBe(true);
      await expect(hasExecutor(identifier, DashboardApiName.updateDashboard)).resolves.toBe(true);
    }
    // First test to load every builtin executor; the cold import alone can pass 5s on CI.
  }, 30_000);

  it('runs calculator calls persisted under the pre-rename identifier', async () => {
    await registerBuiltinToolExecutors();

    for (const identifier of ['builtin-calculator', 'lobe-calculator']) {
      await expect(hasExecutor(identifier, 'calculate')).resolves.toBe(true);
    }
  }, 30_000);

  it('runs skills calls, authoring included, under the current and the pre-rename identifier', async () => {
    await registerBuiltinToolExecutors();

    for (const identifier of [SkillsIdentifier, LegacySkillsIdentifier]) {
      for (const apiName of [
        SkillsApiName.activateSkill,
        SkillsApiName.runCommand,
        SkillsApiName.createSkill,
        SkillsApiName.updateSkill,
      ])
        await expect(hasExecutor(identifier, apiName)).resolves.toBe(true);
    }
  }, 30_000);

  it('registers multimodal understanding executor APIs', async () => {
    await registerBuiltinToolExecutors();

    await expect(hasExecutor(LobeAgentIdentifier, LobeAgentApiName.analyzeMedia)).resolves.toBe(
      true,
    );
  }, 30_000);

  it.each([
    ['antigravity', 'run_command'],
    ['grok-build', 'execute'],
  ])(
    'registers the hook-only %s executor without exposing invokable APIs',
    async (identifier, apiName) => {
      await registerBuiltinToolExecutors();

      expect(getRegisteredIdentifiers()).toContain(identifier);
      await expect(hasExecutor(identifier, apiName)).resolves.toBe(false);
      expect(getApiNamesForIdentifier(identifier)).toEqual([]);
    },
    30_000,
  );

  it('rejects nested sub-agent execution', async () => {
    const subAgentRun = vi.fn();
    const baseContext = {
      isSubAgent: true,
      messageId: 'tool-message-id',
      subAgent: { run: subAgentRun },
    };

    await expect(
      invokeExecutor(
        LobeAgentIdentifier,
        LobeAgentApiName.callSubAgent,
        { description: 'Nested work', instruction: 'Do nested work' },
        baseContext,
      ),
    ).resolves.toMatchObject({
      error: { type: 'NestedSubAgentNotAllowed' },
      success: false,
    });

    expect(subAgentRun).not.toHaveBeenCalled();
  }, 30_000);
});
