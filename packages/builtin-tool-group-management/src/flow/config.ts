import {
  DEFAULT_GROUP_FLOW_MAX_RETRIES,
  type GroupFlow,
  type GroupFlowConfigSnapshot,
  type GroupFlowStep,
  type GroupFlowStepType,
  MAX_GROUP_FLOW_STEPS,
} from '@lobechat/types';

/** A step as the model writes it: references may be step numbers, most fields may be missing. */
export interface FlowStepDraft {
  agentIds?: string[];
  id?: string;
  inputs?: (number | string)[];
  instruction?: string;
  onFail?: { backTo: number | string; maxRetries?: number };
  passCriteria?: string;
  title: string;
  type?: GroupFlowStepType;
}

const text = (value?: string) => value?.trim() || undefined;

/**
 * Turn a draft into a flow that can run, or say what is wrong with it. The
 * model reads the errors, so each names the step and the way out.
 */
export const normalizeFlowSteps = (
  drafts: FlowStepDraft[],
  memberIds: string[],
): { errors: string[]; steps: GroupFlowStep[] } => {
  const errors: string[] = [];
  if (drafts.length > MAX_GROUP_FLOW_STEPS)
    errors.push(`A flow has at most ${MAX_GROUP_FLOW_STEPS} steps.`);

  const used = new Set<string>();
  const ids = drafts.map((draft, index) => {
    let id = draft.id?.trim() || `step-${index + 1}`;
    for (let i = 2; used.has(id); i += 1) id = `step-${index + 1}-${i}`;
    used.add(id);
    return id;
  });
  const resolve = (reference: number | string): string | undefined => {
    const value = String(reference).trim();
    if (ids.includes(value)) return value;
    if (/^\d+$/.test(value)) return ids[Number(value) - 1];
    const byTitle = drafts.findIndex((draft) => draft.title?.trim() === value);
    return ids[byTitle];
  };

  const steps = drafts.map((draft, index): GroupFlowStep => {
    const name = `Step ${index + 1}`;
    const title = text(draft.title) ?? '';
    if (!title) errors.push(`${name} needs a title.`);

    const agentIds = [...new Set(draft.agentIds ?? [])];
    const type = draft.type ?? (agentIds.length > 0 ? 'agents' : 'leader');
    if (type === 'agents') {
      if (agentIds.length === 0) errors.push(`${name} needs at least one member.`);
      const missing = agentIds.filter((id) => !memberIds.includes(id));
      if (missing.length > 0)
        errors.push(`${name} names agents who are not in this group: ${missing.join(', ')}.`);
    }

    const step: GroupFlowStep = { id: ids[index], title, type };
    if (type === 'agents') step.agentIds = agentIds;
    if (text(draft.instruction)) step.instruction = text(draft.instruction);

    if (type === 'agents' && draft.inputs) {
      const inputs = draft.inputs.map(resolve);
      if (inputs.some((id) => !id || ids.indexOf(id) >= index))
        errors.push(`${name} can only read steps before it.`);
      step.inputs = inputs.filter((id): id is string => !!id);
    }

    if (type === 'agents' && text(draft.passCriteria)) {
      step.passCriteria = text(draft.passCriteria);
      if (draft.onFail) {
        const backTo = resolve(draft.onFail.backTo);
        if (!backTo || ids.indexOf(backTo) >= index)
          errors.push(`${name} can only send work back to a step before it.`);
        else
          step.onFail = {
            backTo,
            maxRetries: Math.min(
              10,
              Math.max(0, Math.round(draft.onFail.maxRetries ?? DEFAULT_GROUP_FLOW_MAX_RETRIES)),
            ),
          };
      }
    }
    return step;
  });

  return { errors, steps };
};

export type FlowStepField =
  'agentIds' | 'inputs' | 'instruction' | 'onFail' | 'passCriteria' | 'title' | 'type';

export type FlowChange =
  | { index: number; kind: 'added'; step: GroupFlowStep }
  | {
      before: GroupFlowStep;
      fields: FlowStepField[];
      index: number;
      kind: 'changed';
      step: GroupFlowStep;
    }
  | { kind: 'moved' }
  | { index: number; kind: 'removed'; step: GroupFlowStep }
  | {
      after?: number;
      before?: number;
      field: 'compressionThreshold' | 'maxCost' | 'maxDuration';
      kind: 'limit';
    }
  | { kind: 'stepByStep'; value: boolean };

const STEP_FIELDS: FlowStepField[] = [
  'title',
  'type',
  'agentIds',
  'instruction',
  'inputs',
  'passCriteria',
  'onFail',
];
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** What an edit changed, for the card in the conversation and the marks in the panel. */
export const diffFlowConfig = (
  before: GroupFlowConfigSnapshot,
  after: GroupFlowConfigSnapshot,
): FlowChange[] => {
  const changes: FlowChange[] = [];
  const old = before.flow?.steps ?? [];
  const steps = after.flow?.steps ?? [];

  for (const [index, step] of steps.entries()) {
    const previous = old.find((item) => item.id === step.id);
    if (!previous) {
      changes.push({ index, kind: 'added', step });
      continue;
    }
    const fields = STEP_FIELDS.filter((field) => !same(previous[field], step[field]));
    if (fields.length > 0) changes.push({ before: previous, fields, index, kind: 'changed', step });
  }
  for (const [index, step] of old.entries())
    if (!steps.some((item) => item.id === step.id)) changes.push({ index, kind: 'removed', step });

  const kept = (list: GroupFlowStep[], other: GroupFlowStep[]) =>
    list.filter((step) => other.some((item) => item.id === step.id)).map((step) => step.id);
  if (!same(kept(old, steps), kept(steps, old))) changes.push({ kind: 'moved' });

  if (!!before.flow?.stepByStep !== !!after.flow?.stepByStep)
    changes.push({ kind: 'stepByStep', value: !!after.flow?.stepByStep });

  for (const field of ['maxCost', 'maxDuration', 'compressionThreshold'] as const)
    if (before.limits?.[field] !== after.limits?.[field])
      changes.push({
        after: after.limits?.[field],
        before: before.limits?.[field],
        field,
        kind: 'limit',
      });

  return changes;
};

export const isSameFlowConfig = (a: GroupFlowConfigSnapshot, b: GroupFlowConfigSnapshot) =>
  diffFlowConfig(a, b).length === 0;

/** Drop a member who left from every step, so the flow never names someone who is gone. */
export const removeMemberFromFlow = (flow: GroupFlow, agentId: string): GroupFlow => ({
  ...flow,
  steps: flow.steps.map((step) =>
    step.agentIds?.includes(agentId)
      ? { ...step, agentIds: step.agentIds.filter((id) => id !== agentId) }
      : step,
  ),
});
