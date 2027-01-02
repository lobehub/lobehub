import type { VerifyCheckItem } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiGenerationService } from '@/server/services/aiGeneration';

import { VERIFY_PLAN_MODEL_CONFIG } from '../modelConfig';
import { VerifyPlanGeneratorService } from '../planGenerator';

// Mock the model modules the generator constructs (holistic fallback).
const {
  confirmPlanMock,
  createCriterionMock,
  createRubricMock,
  ensureForOperationMock,
  findByIdsMock,
  generateObjectMock,
  getCriteriaMock,
  getUserSettingsMock,
  setCriteriaMock,
  setPlanMock,
} = vi.hoisted(() => ({
  confirmPlanMock: vi.fn(),
  createCriterionMock: vi.fn(async (input: any) => ({ id: 'created-criterion', ...input })),
  createRubricMock: vi.fn(async () => ({ id: 'rub-created' })),
  ensureForOperationMock: vi.fn(async () => ({ id: 'run-1' })),
  findByIdsMock: vi.fn(async () => [] as any[]),
  generateObjectMock: vi.fn(),
  getCriteriaMock: vi.fn(async () => [] as any[]),
  getUserSettingsMock: vi.fn(async (): Promise<any> => undefined),
  setCriteriaMock: vi.fn(),
  setPlanMock: vi.fn(async (_runId: string, _items: any[]) => {}),
}));

vi.mock('@/database/models/verifyRun', () => ({
  VerifyRunModel: vi.fn(function () {
    return {
      ensureForOperation: ensureForOperationMock,
      confirmPlan: confirmPlanMock,
      setPlan: setPlanMock,
    };
  }),
}));
vi.mock('@/database/models/verifyRubric', () => ({
  VerifyRubricModel: vi.fn(function () {
    return {
      create: createRubricMock,
      getCriteria: getCriteriaMock,
      setCriteria: setCriteriaMock,
    };
  }),
}));
vi.mock('@/database/models/verifyCriterion', () => ({
  VerifyCriterionModel: vi.fn(function () {
    return {
      create: createCriterionMock,
      findByIds: findByIdsMock,
    };
  }),
}));
vi.mock('@/database/models/user', () => ({
  UserModel: vi.fn(function () {
    return { getUserSettings: getUserSettingsMock };
  }),
}));
vi.mock('@/database/models/document', () => ({
  DocumentModel: vi.fn(function () {
    return {};
  }),
}));
vi.mock('@/server/services/aiGeneration', () => ({
  AiGenerationService: vi.fn(function () {
    return { generateObject: generateObjectMock };
  }),
}));

const db = {} as any;
const lastPlan = (): VerifyCheckItem[] => setPlanMock.mock.calls.at(-1)![1] as VerifyCheckItem[];

describe('generateDraftPlan — holistic fallback', () => {
  beforeEach(() => {
    setPlanMock.mockClear();
    getCriteriaMock.mockResolvedValue([]);
    findByIdsMock.mockResolvedValue([]);
  });

  it('synthesizes one agent-type holistic check from the requirement when no criteria', async () => {
    const svc = new VerifyPlanGeneratorService(db, 'user-1');
    await svc.generateDraftPlan({
      goal: 'do the thing',
      holisticFallback: true,
      operationId: 'op-1',
      requirement: 'The UI shows the new badge',
    });

    const plan = lastPlan();
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({
      description: 'The UI shows the new badge',
      onFail: 'manual',
      required: true,
      verifierType: 'agent',
    });
  });

  it('falls back to the goal when no requirement', async () => {
    const svc = new VerifyPlanGeneratorService(db, 'user-1');
    await svc.generateDraftPlan({
      goal: 'fix the bug',
      holisticFallback: true,
      operationId: 'op-1',
    });
    expect(lastPlan()[0].description).toBe('fix the bug');
  });

  it('does NOT synthesize when holisticFallback is off — empty plan stays empty', async () => {
    const svc = new VerifyPlanGeneratorService(db, 'user-1');
    await svc.generateDraftPlan({ goal: 'x', holisticFallback: false, operationId: 'op-1' });
    expect(lastPlan()).toHaveLength(0);
  });

  it('does NOT add a holistic item when criteria already produced items', async () => {
    getCriteriaMock.mockResolvedValue([
      {
        description: null,
        documentId: null,
        id: 'c1',
        onFail: 'manual',
        required: true,
        title: 'Crit 1',
        verifierConfig: {},
        verifierType: 'llm',
      },
    ]);
    const svc = new VerifyPlanGeneratorService(db, 'user-1');
    await svc.generateDraftPlan({
      goal: 'x',
      holisticFallback: true,
      operationId: 'op-1',
      verifyRubricId: 'rub-1',
    });

    const plan = lastPlan();
    expect(plan).toHaveLength(1);
    expect(plan[0].id).toBe('c1');
    expect(plan[0].title).toBe('Crit 1');
    expect(plan[0].verifierType).toBe('llm');
  });

  it('preserves verifierConfig from mounted criteria in the frozen plan', async () => {
    getCriteriaMock.mockResolvedValue([
      {
        id: 'c-evidence',
        onFail: 'auto_repair',
        required: true,
        title: 'Visual proof',
        verifierConfig: {
          requiredEvidence: [{ modality: 'image', scope: 'run_evidence', type: 'screenshot' }],
        },
        verifierType: 'llm',
      },
    ]);

    await new VerifyPlanGeneratorService(db, 'user-1').generateDraftPlan({
      goal: 'x',
      operationId: 'op-1',
      verifyRubricId: 'rub-1',
    });

    expect(lastPlan()[0].verifierConfig).toEqual({
      requiredEvidence: [{ modality: 'image', scope: 'run_evidence', type: 'screenshot' }],
    });
  });
});

describe('verify plan generation model', () => {
  beforeEach(() => {
    generateObjectMock.mockReset();
  });

  it('keeps generic task criteria generation on the verify-plan scenario and pinned model', async () => {
    generateObjectMock.mockResolvedValue({ criteria: [] });

    await new VerifyPlanGeneratorService(db, 'user-1').generateCriteria({
      goal: 'Ship the feature',
    });

    expect(generateObjectMock).toHaveBeenCalledWith(
      expect.objectContaining(VERIFY_PLAN_MODEL_CONFIG),
      expect.objectContaining({
        tracing: expect.objectContaining({ scenario: 'verify_plan_gen' }),
      }),
    );
  });

  it('splits an undecomposed requirement on the pinned model without a caller model', async () => {
    generateObjectMock.mockResolvedValue({ criteria: [] });

    await new VerifyPlanGeneratorService(db, 'user-1').generateDraftPlan({
      enableAiGeneration: true,
      goal: 'Ship the feature',
      holisticFallback: true,
      operationId: 'op-1',
    });

    expect(generateObjectMock).toHaveBeenCalledTimes(1);
    expect(generateObjectMock).toHaveBeenCalledWith(
      expect.objectContaining(VERIFY_PLAN_MODEL_CONFIG),
      expect.any(Object),
    );
  });

  /**
   * Regression: plan-generation models occasionally emit `required: false` on
   * every generated criterion. With zero required checks,
   * `VerifyStatusService.recompute` rolled up `passed` while
   * `reviewGoalDelivery` errored with "Goal Acceptance has no required checks".
   */
  describe('required check guard', () => {
    const criterion = (title: string, required: boolean) => ({
      description: `Verify ${title}`,
      onFail: 'auto_repair' as const,
      required,
      requiredEvidence: [],
      title,
      verifierType: 'agent' as const,
    });

    it('promotes all AI-generated items to required when every generated criterion is optional', async () => {
      generateObjectMock.mockResolvedValue({
        criteria: [criterion('Menu actions', false), criterion('Shortcut bindings', false)],
      });

      await new VerifyPlanGeneratorService(db, 'user-1').generateDraftPlan({
        enableAiGeneration: true,
        goal: 'Bind menus and shortcuts',
        holisticFallback: true,
        operationId: 'op-1',
      });

      const plan = lastPlan();
      expect(plan).toHaveLength(2);
      expect(plan.map((item) => item.required)).toEqual([true, true]);
    });

    it('preserves optional items when at least one AI-generated criterion is required', async () => {
      generateObjectMock.mockResolvedValue({
        criteria: [criterion('Menu actions', true), criterion('Nice-to-have polish', false)],
      });

      await new VerifyPlanGeneratorService(db, 'user-1').generateDraftPlan({
        enableAiGeneration: true,
        goal: 'Bind menus and shortcuts',
        holisticFallback: true,
        operationId: 'op-1',
      });

      expect(lastPlan().map((item) => item.required)).toEqual([true, false]);
    });

    it('preserves an optional AI-generated complement when a mounted criterion is already required', async () => {
      getCriteriaMock.mockResolvedValue([
        {
          description: null,
          documentId: null,
          id: 'c1',
          onFail: 'manual',
          required: true,
          title: 'Mounted required check',
          verifierConfig: {},
          verifierType: 'llm',
        },
      ]);
      generateObjectMock.mockResolvedValue({
        criteria: [criterion('Nice-to-have polish', false)],
      });

      await new VerifyPlanGeneratorService(db, 'user-1').generateDraftPlan({
        enableAiGeneration: true,
        goal: 'Bind menus and shortcuts',
        operationId: 'op-1',
        verifyRubricId: 'rub-1',
      });

      expect(lastPlan().map((item) => item.required)).toEqual([true, false]);
    });

    it('promotes all drafts in generateCriteria when every generated criterion is optional', async () => {
      generateObjectMock.mockResolvedValue({
        criteria: [criterion('Menu actions', false), criterion('Shortcut bindings', false)],
      });

      const drafts = await new VerifyPlanGeneratorService(db, 'user-1').generateCriteria({
        goal: 'Bind menus and shortcuts',
      });

      expect(drafts).toHaveLength(2);
      expect(drafts.map((item) => item.required)).toEqual([true, true]);
    });
  });

  /**
   * Regression: a Task's run goal opens with English scaffolding ("Verify only
   * this Task…") around a Chinese brief, and "write in the language of the run
   * goal" produced English check titles on a Chinese account's acceptance page.
   */
  describe('output language', () => {
    const systemPrompt = () =>
      (generateObjectMock.mock.calls.at(-1)![0] as { messages: { content: string }[] }).messages[0]
        .content;
    const taskGoal = 'Verify only this Task: 挤水分 A/C。\n\nRequired Task outcome: 删除死代码';

    it("writes criteria in the account's response language", async () => {
      generateObjectMock.mockResolvedValue({ criteria: [] });
      getUserSettingsMock.mockResolvedValue({ general: { responseLanguage: 'zh-CN' } });

      await new VerifyPlanGeneratorService(db, 'user-1').generateDraftPlan({
        enableAiGeneration: true,
        goal: taskGoal,
        operationId: 'op-1',
      });

      expect(systemPrompt()).toContain(
        'title, description, instruction and every requiredEvidence hint in zh-CN',
      );
    });

    it('falls back to the goal content language, not its English scaffolding, when unset', async () => {
      generateObjectMock.mockResolvedValue({ criteria: [] });
      getUserSettingsMock.mockResolvedValue({ general: {} });

      await new VerifyPlanGeneratorService(db, 'user-1').generateCriteria({ goal: taskGoal });

      expect(systemPrompt()).toContain('Ignore the English system wording');
    });

    it('does not let a settings read failure block plan generation', async () => {
      generateObjectMock.mockResolvedValue({ criteria: [] });
      getUserSettingsMock.mockRejectedValue(new Error('db down'));

      await new VerifyPlanGeneratorService(db, 'user-1').generateCriteria({ goal: taskGoal });

      expect(systemPrompt()).toContain('Ignore the English system wording');
    });
  });
});

/**
 * Regression: plan generation in a workspace billed the caller's personal budget because the
 * model call was built without the workspace id, so the cost never reached workspace spend.
 */
describe('verify plan generation billing scope', () => {
  beforeEach(() => {
    generateObjectMock.mockReset();
    vi.mocked(AiGenerationService).mockClear();
  });

  it('bills criteria generation to the workspace it runs in', async () => {
    generateObjectMock.mockResolvedValue({ criteria: [] });

    await new VerifyPlanGeneratorService(db, 'user-1', 'ws-1').generateCriteria({
      goal: 'Ship the feature',
    });

    expect(AiGenerationService).toHaveBeenCalledWith(db, 'user-1', 'ws-1');
  });

  it('bills the requirement split to the workspace it runs in', async () => {
    generateObjectMock.mockResolvedValue({ criteria: [] });

    await new VerifyPlanGeneratorService(db, 'user-1', 'ws-1').generateDraftPlan({
      enableAiGeneration: true,
      goal: 'Ship the feature',
      holisticFallback: true,
      operationId: 'op-1',
    });

    expect(generateObjectMock).toHaveBeenCalledTimes(1);
    expect(AiGenerationService).toHaveBeenCalledWith(db, 'user-1', 'ws-1');
  });
});
