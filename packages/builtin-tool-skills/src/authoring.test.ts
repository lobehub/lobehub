import { describe, expect, it, vi } from 'vitest';

import {
  LEARNING_LOG_PATH,
  type SkillAuthoringService,
  SkillsExecutionRuntime,
  withLearningLog,
} from './ExecutionRuntime';
import { SkillsExecutor } from './executor';
import { SkillsManifest } from './manifest';
import { SkillsManifest as DesktopSkillsManifest } from './manifest.desktop';
import { resolveSkillsManifest } from './resolveManifest';
import { resolveSkillsRestrictedManifest } from './resolveRestrictedManifest';
import {
  AGENT_SHARE_SKILL_API_NAMES,
  isSkillsIdentifier,
  LegacySkillsIdentifier,
  normalizeSkillsIdentifier,
  SKILL_AUTHORING_API_NAMES,
  SKILL_CHANGE_TYPES,
  SkillsApiName,
  SkillsIdentifier,
} from './types';

const authoringApis = [...SKILL_AUTHORING_API_NAMES].sort();
const apiNames = (manifest: { api: { name: string }[] } | null | undefined) =>
  (manifest?.api ?? []).map(({ name }) => name);
const offersAuthoring = (manifest: { api: { name: string }[] } | null | undefined) =>
  authoringApis.filter((name) => apiNames(manifest).includes(name)).sort();

describe('skills tool identifier', () => {
  it('is builtin-skills, with lobe-skills kept as the legacy alias', () => {
    expect(SkillsIdentifier).toBe('builtin-skills');
    expect(LegacySkillsIdentifier).toBe('lobe-skills');
    expect(SkillsManifest.identifier).toBe(SkillsIdentifier);
    expect(DesktopSkillsManifest.identifier).toBe(SkillsIdentifier);
  });

  it('matches both ids and normalizes only the legacy one', () => {
    expect(isSkillsIdentifier(SkillsIdentifier)).toBe(true);
    expect(isSkillsIdentifier(LegacySkillsIdentifier)).toBe(true);
    expect(isSkillsIdentifier('builtin-skill-store')).toBe(false);
    expect(normalizeSkillsIdentifier(LegacySkillsIdentifier)).toBe(SkillsIdentifier);
    expect(normalizeSkillsIdentifier('lobe-task')).toBe('lobe-task');
  });
});

describe('skill authoring APIs', () => {
  it('are offered by the web and desktop manifests of a normal run', () => {
    expect(offersAuthoring(SkillsManifest)).toEqual(authoringApis);
    expect(offersAuthoring(DesktopSkillsManifest)).toEqual(authoringApis);
    expect(SkillsManifest.systemRole).toContain('<skill_authoring>');
    expect(DesktopSkillsManifest.systemRole).toContain('<skill_authoring>');
  });

  it.each([
    ['sandbox', { executionEnv: 'sandbox' as const }],
    ['device', { executionEnv: 'device' as const }],
    ['desktop-local', { executionEnv: 'local' as const }],
    ['device-unrouted', { executionEnv: 'device-unrouted' as const }],
    ['page scope', { scope: 'page' as const }],
  ])('stay offered on a %s run', (_label, context) => {
    const manifest = resolveSkillsManifest(context);
    expect(offersAuthoring(manifest)).toEqual(authoringApis);
    expect(manifest?.systemRole).toContain('<skill_authoring>');
  });

  it('are absent from the Agent Share projection', () => {
    const shared = resolveSkillsRestrictedManifest({
      allowedApiNames: [...AGENT_SHARE_SKILL_API_NAMES],
      restriction: 'agentShare',
    });

    expect(offersAuthoring(shared)).toEqual([]);
    expect(shared?.systemRole).not.toContain('<skill_authoring>');
    expect(shared?.systemRole).not.toContain('createSkill');
  });

  it('are not in the visitor-safe API set, so the share gate denies them', () => {
    for (const apiName of SKILL_AUTHORING_API_NAMES)
      expect(AGENT_SHARE_SKILL_API_NAMES.has(apiName)).toBe(false);
  });

  it('refuses a restricted projection that would include an authoring API', () => {
    expect(
      resolveSkillsRestrictedManifest({
        allowedApiNames: [...AGENT_SHARE_SKILL_API_NAMES, SkillsApiName.createSkill],
        restriction: 'agentShare',
      }),
    ).toBeUndefined();
  });

  it('require the full package on create', () => {
    const create = SkillsManifest.api.find((api) => api.name === SkillsApiName.createSkill);
    expect(create?.parameters.required).toEqual(['name', 'description', 'body', 'summary', 'note']);
    expect(Object.keys(create?.parameters.properties ?? {})).toContain('files');
  });

  it('have a runtime method and an executor method for every API', () => {
    const runtime = new SkillsExecutionRuntime({ service: {} as never });
    const executor = new SkillsExecutor(runtime);

    for (const apiName of Object.values(SkillsApiName)) {
      expect(typeof (runtime as unknown as Record<string, unknown>)[apiName]).toBe('function');
      expect(executor.hasApi(apiName)).toBe(true);
    }
    expect(apiNames(SkillsManifest).sort()).toEqual(Object.values(SkillsApiName).sort());
  });
});

describe('SkillsExecutionRuntime authoring', () => {
  const service = () =>
    ({
      createSkill: vi.fn(async () => ({
        description: 'd',
        files: [],
        id: 'skill-1',
        name: 'weekly-report',
        version: 1,
      })),
      getSkill: vi.fn(),
      listSkills: vi.fn(async () => []),
      updateSkill: vi.fn(),
    }) satisfies SkillAuthoringService;

  it('writes for the agent it was built with, never one from the arguments', async () => {
    const authoring = service();
    const runtime = new SkillsExecutionRuntime({
      authoring: { agentId: 'agent-1', operationId: 'op-1', service: authoring },
      service: {} as never,
    });

    const result = await runtime.createSkill({
      agentId: 'agent-other',
      body: 'b',
      description: 'd',
      name: 'weekly-report',
      note: 'first version',
      summary: 'what changes for you',
    } as never);

    expect(result.success).toBe(true);
    expect(authoring.createSkill).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent-1',
        origin: { agentId: 'agent-1', kind: 'agent', operationId: 'op-1' },
      }),
    );
  });

  it('hands the agent the skill page link when the registry has one', async () => {
    const authoring = service();
    authoring.createSkill.mockResolvedValueOnce({
      description: 'd',
      files: [],
      id: 'skl_1',
      name: 'weekly-report',
      url: 'https://app.lobehub.com/skills/skl_1',
      version: 1,
    } as never);
    const runtime = new SkillsExecutionRuntime({
      authoring: { agentId: 'agent-1', service: authoring },
      service: {} as never,
    });

    const result = await runtime.createSkill({
      body: 'b',
      description: 'd',
      name: 'weekly-report',
      note: 'first version',
      summary: 'what changes for you',
    });

    expect(result.content).toContain('https://app.lobehub.com/skills/skl_1');
    expect(result.state).toMatchObject({ url: 'https://app.lobehub.com/skills/skl_1' });
  });

  it.each([...SKILL_AUTHORING_API_NAMES])(
    'refuses %s when the host gave it no skill registry',
    async (apiName) => {
      const runtime = new SkillsExecutionRuntime({ service: {} as never });

      const result = await (runtime as any)[apiName]({ body: 'b', description: 'd', name: 'x' });

      expect(result.success).toBe(false);
      expect(result.error).toMatchObject({ type: 'SKILL_AUTHORING_UNAVAILABLE' });
    },
  );
});

describe('SkillsExecutor authoring', () => {
  it('keeps the registry code as the error type', async () => {
    const runtime = new SkillsExecutionRuntime({
      authoring: {
        agentId: 'agent-1',
        service: {
          createSkill: vi.fn(async () => {
            throw Object.assign(new Error('Name taken'), { code: 'NAME_TAKEN' });
          }),
          getSkill: vi.fn(),
          listSkills: vi.fn(),
          updateSkill: vi.fn(),
        },
      },
      service: {} as never,
    });
    const executor = new SkillsExecutor(runtime);

    const result = await executor.createSkill(
      {
        body: 'b',
        description: 'd',
        name: 'weekly-report',
        note: 'first version',
        summary: 'what changes for you',
      },
      {} as never,
    );

    expect(result.success).toBe(false);
    expect(result.error?.type).toBe('NAME_TAKEN');
    expect(result.content).toContain('Name taken');
  });

  it('builds the runtime from the call context', async () => {
    const listSkills = vi.fn(async () => []);
    const executor = new SkillsExecutor(
      (ctx) =>
        new SkillsExecutionRuntime({
          authoring: {
            agentId: ctx.agentId,
            service: { createSkill: vi.fn(), getSkill: vi.fn(), listSkills, updateSkill: vi.fn() },
          },
          service: {} as never,
        }),
    );

    const result = await executor.listSkills({}, { agentId: 'agent-9' } as never);

    expect(result.success).toBe(true);
    expect(listSkills).toHaveBeenCalledWith({ agentId: 'agent-9' });
  });
});

describe('skill self-update hook', () => {
  const apiNamed = (name: string) => SkillsManifest.api.find((api) => api.name === name);

  it('asks the body to end with a Self-update section and a ledger', () => {
    const create = apiNamed(SkillsApiName.createSkill);

    expect(create?.description).toContain('## Self-update');
    expect(create?.description).toContain(LEARNING_LOG_PATH);
  });

  it('offers changeType on updateSkill without requiring it', () => {
    const update = apiNamed(SkillsApiName.updateSkill);
    const properties = update?.parameters.properties as Record<string, { enum?: string[] }>;

    expect(Object.keys(properties)).toContain('changeType');
    expect(properties.changeType?.enum).toEqual([...SKILL_CHANGE_TYPES]);
    expect(update?.parameters.required ?? []).not.toContain('changeType');
  });

  it('carries the hook and the ledger path into the authoring prompt', () => {
    expect(SkillsManifest.systemRole).toContain('<self_update_hook>');
    expect(SkillsManifest.systemRole).toContain(LEARNING_LOG_PATH);
    expect(DesktopSkillsManifest.systemRole).toContain('<self_update_hook>');
  });
});

describe('withLearningLog', () => {
  it('seeds the ledger when the caller did not write one', () => {
    const files = withLearningLog([{ content: 'a', path: 'references/a.md' }]);

    expect(files.map(({ path }) => path)).toEqual(['references/a.md', LEARNING_LOG_PATH]);
    expect(files.at(-1)?.content).toContain('LRN-YYYYMMDD-NN');
  });

  it('keeps the ledger the caller wrote', () => {
    const ledger = { content: 'mine', path: LEARNING_LOG_PATH };

    expect(withLearningLog([ledger])).toEqual([ledger]);
    expect(withLearningLog()).toEqual([expect.objectContaining({ path: LEARNING_LOG_PATH })]);
  });
});
