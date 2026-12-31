import type { GroupFlowStep } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { diffFlowConfig, normalizeFlowSteps } from './config';
import { planFlowStep } from './plan';
import { buildMemberInstruction } from './prompt';
import { deriveFlowRuns, findReplaced } from './run';
import type { FlowExecution, FlowSourceMessage, PlanFlowStepRequest } from './types';
import { parseVerdict, stripVerdict } from './verdict';

const LEADER = 'agt_leader';
const members = ['agt_a', 'agt_b', 'agt_writer', 'agt_checker'];
const steps: GroupFlowStep[] = [
  { agentIds: ['agt_a', 'agt_b'], id: 'collect', title: 'Collect', type: 'agents' },
  { agentIds: ['agt_writer'], id: 'draft', title: 'Draft', type: 'agents' },
  {
    agentIds: ['agt_checker'],
    id: 'check',
    onFail: { backTo: 'draft', maxRetries: 1 },
    passCriteria: 'every price has a source',
    title: 'Check',
    type: 'agents',
  },
  { id: 'approve', title: 'Approve', type: 'confirm' },
  { id: 'publish', title: 'Publish', type: 'leader' },
];

/** Plays the leader and the members against the real planner, message by message. */
class Conversation {
  messages: FlowSourceMessage[] = [];
  limits: { maxCost?: number; maxDuration?: number } = {};
  stepByStep = false;
  steps = steps;
  private clock = 1000;
  private seq = 0;

  private push(message: Omit<FlowSourceMessage, 'createdAt' | 'id'>) {
    this.clock += 1000;
    this.seq += 1;
    const row = { ...message, createdAt: this.clock, id: `m${this.seq}`, updatedAt: this.clock };
    this.messages.push(row);
    return row;
  }

  user(content: string) {
    return this.push({ content, role: 'user' });
  }

  leader(content: string) {
    return this.push({ agentId: LEADER, content, role: 'assistant' });
  }

  run(active?: boolean) {
    return deriveFlowRuns(this.messages, {
      active,
      now: this.clock,
      stepByStep: this.stepByStep,
    }).at(-1);
  }

  plan(request: PlanFlowStepRequest = {}) {
    return planFlowStep(request, {
      flowSteps: this.steps,
      limits: this.limits,
      memberIds: members,
      run: this.run(),
      stepByStep: this.stepByStep,
      userSpokeAt: this.messages.findLast((message) => message.role === 'user')?.createdAt,
    });
  }

  /** Call the tool; members answer with what `results` says, in order. */
  call(
    request: PlanFlowStepRequest = {},
    results?: {
      content?: string;
      cost?: number;
      status?: 'completed' | 'error';
      stopped?: boolean;
    }[],
  ) {
    const runId = this.run()?.id;
    const result = this.plan(request);
    if (!result.ok) {
      const { refusal } = result;
      this.push({
        agentId: LEADER,
        content: refusal.message,
        pluginState: refusal.code === 'hold' ? { flow: { hold: refusal.hold, runId } } : {},
        role: 'tool',
      });
      return refusal.code === 'hold' ? `hold:${refusal.hold}` : refusal.code;
    }
    const { plan } = result;
    const row = this.push({
      agentId: LEADER,
      content: '',
      pluginState: {
        flow: {
          agentIds: plan.agentIds,
          attempt: plan.attempt,
          limitLifted: plan.limitLifted,
          only: plan.only,
          retry: plan.retry,
          runId: plan.isNewRun ? `run-${this.seq}` : runId,
          stepId: plan.step.id,
          steps: plan.steps,
        },
        status: 'pending',
      },
      role: 'tool',
    });
    if (plan.step.type !== 'agents') row.content = 'ok';
    else if (results) this.finish(row, plan.agentIds, results);
    return `${plan.step.id}#${plan.attempt}`;
  }

  finish(
    row: FlowSourceMessage,
    agentIds: string[],
    results: {
      content?: string;
      cost?: number;
      status?: 'completed' | 'error';
      stopped?: boolean;
    }[],
  ) {
    const state = (result: (typeof results)[number]) => ({
      status: result.status ?? 'completed',
      stopped: result.stopped,
      totalCost: result.cost,
    });
    if (agentIds.length === 1) {
      row.content = results[0].content ?? 'done';
      row.pluginState = { ...row.pluginState, ...state(results[0]) };
    } else {
      for (const [index, result] of results.entries())
        this.push({
          content: result.content ?? 'done',
          memberAnchor: { agentId: agentIds[index], index },
          parentId: row.id,
          pluginState: state(result),
          role: 'tool',
        });
      row.content = 'All done';
      row.pluginState = { ...row.pluginState, status: 'completed' };
    }
    this.clock += 1000;
    row.updatedAt = this.clock;
  }
}

const toCheck = () => {
  const chat = new Conversation();
  chat.user('write it');
  chat.call({}, [
    { content: 'facts A', cost: 0.1 },
    { content: 'facts B', cost: 0.2 },
  ]);
  chat.call({}, [{ content: 'draft v1' }]);
  return chat;
};

describe('flow run', () => {
  it('goes through every step and stops for the user before the last one', () => {
    const chat = toCheck();
    expect(chat.call({}, [{ content: 'fine\n<verdict>pass</verdict>' }])).toBe('check#1');
    expect(chat.call()).toBe('approve#1');
    chat.leader('Ready. Publish it?');
    expect(chat.run(false)).toMatchObject({ currentIndex: 3, hold: 'confirm', status: 'waiting' });
    // The leader can not answer for the user.
    expect(chat.call()).toBe('hold:confirm');

    chat.user('go on');
    expect(chat.call()).toBe('publish#1');
    chat.leader('Here is the report.');
    const run = chat.run(false)!;
    expect(run.status).toBe('completed');
    expect(run.steps.map((item) => item.status)).toEqual(
      Array.from({ length: 5 }).fill('completed'),
    );
    expect(run.steps[4].members[0].content).toBe('Here is the report.');
    expect(run.cost).toBeCloseTo(0.3);
    expect(chat.call()).toBe('finished');
  });

  it('starts another run when the user brings new work after the last one ended', () => {
    const chat = new Conversation();
    chat.steps = steps.slice(0, 2);
    chat.user('first');
    chat.call({}, [{}, {}]);
    chat.call({}, [{}]);
    chat.user('second');
    expect(chat.call({}, [{}, {}])).toBe('collect#1');
    expect(deriveFlowRuns(chat.messages, { active: false }).map((run) => run.status)).toEqual([
      'completed',
      'stopped',
    ]);
  });

  it('refuses a second call while members work, and one for a step out of order', () => {
    const chat = new Conversation();
    chat.user('write it');
    expect(chat.call()).toBe('collect#1');
    expect(chat.run(true)!.status).toBe('running');
    expect(chat.call()).toBe('busy');

    const other = toCheck();
    expect(other.call({ stepId: 'publish' })).toBe('invalid');
    expect(other.call({ stepId: '3' }, [{ content: '<verdict>pass</verdict>' }])).toBe('check#1');
  });

  it('sends rejected work back, whatever step was named, then asks after the last round', () => {
    const chat = toCheck();
    chat.call({}, [{ content: 'price missing\n<verdict>fail</verdict>' }]);
    expect(chat.run(false)!.steps[2]).toMatchObject({ rejections: 1, status: 'rejected' });
    expect(chat.call({ stepId: 'approve' }, [{ content: 'draft v2' }])).toBe('draft#2');
    expect(chat.run(false)!.steps.map((item) => item.status)).toEqual([
      'completed',
      'completed',
      'pending',
      'pending',
      'pending',
    ]);
    expect(chat.call({}, [{ content: 'still\n<verdict>fail</verdict>' }])).toBe('check#2');
    expect(chat.call()).toBe('hold:rejected');
    expect(chat.run(false)).toMatchObject({ hold: 'rejected', status: 'waiting' });
    chat.user('take it as it is');
    expect(chat.call({ stepId: 'approve' })).toBe('approve#1');
  });

  it('tells the writer what was wrong and shows the last version', () => {
    const chat = toCheck();
    chat.call({}, [{ content: 'Pagelet price has no source\n<verdict>fail</verdict>' }]);
    const run = chat.run()!;
    const result = chat.plan();
    if (!result.ok) throw new Error('refused');
    const text = buildMemberInstruction({
      agentId: 'agt_writer',
      getName: (id) => id,
      plan: result.plan,
      run,
      userRequests: ['write it'],
    });
    expect(text).toContain('facts A');
    expect(text).toContain('facts B');
    expect(text).toContain('<your_last_version>\ndraft v1');
    expect(text).toContain('Pagelet price has no source');
    expect(text).not.toContain('<verdict>');
  });

  it('keeps a step from reading what it is not meant to see', () => {
    const chat = toCheck();
    chat.steps = steps.map((step) => (step.id === 'check' ? { ...step, inputs: ['draft'] } : step));
    const result = chat.plan();
    if (!result.ok) throw new Error('refused');
    const text = buildMemberInstruction({
      agentId: 'agt_checker',
      getName: (id) => id,
      plan: result.plan,
      run: chat.run(),
      userRequests: ['write it'],
    });
    expect(text).toContain('draft v1');
    expect(text).not.toContain('facts A');
    expect(text).toContain('<verdict>pass</verdict>');
  });

  describe('when a member fails', () => {
    const failed = () => {
      const chat = new Conversation();
      chat.user('write it');
      chat.call({}, [{ content: 'facts A' }, { content: 'boom', status: 'error' }]);
      return chat;
    };

    it('has the leader name who takes over, without asking the user', () => {
      const chat = failed();
      expect(chat.run(true)).toMatchObject({ hold: undefined, status: 'running' });
      expect(chat.run(true)!.steps[0].status).toBe('running');
      expect(chat.call()).toBe('recover');
      expect(chat.messages.at(-1)!.content).toContain('Free: agt_writer, agt_checker');

      const result = chat.plan({ agentIds: ['agt_checker'] });
      const plan = result.ok ? result.plan : undefined;
      expect(plan).toMatchObject({ agentIds: ['agt_checker'], attempt: 1, retry: true });
      expect(
        buildMemberInstruction({
          agentId: 'agt_checker',
          getName: (id) => id.replace('agt_', ''),
          plan: plan!,
          run: chat.run(),
          userRequests: ['write it'],
        }),
      ).toContain('You take over from b, who did not finish');

      chat.call({ agentIds: ['agt_checker'] }, [{ content: 'facts B' }]);
      expect(chat.run()!.steps[0].members.map((member) => member.content)).toEqual([
        'facts A',
        'facts B',
      ]);
      expect(chat.call({}, [{}])).toBe('draft#1');
    });

    it('does not take anyone who already delivered another part, or leave a part open', () => {
      expect(failed().call({ agentIds: ['agt_a'] })).toBe('recover');
      const both = new Conversation();
      both.user('write it');
      both.call({}, [{ status: 'error' }, { status: 'error' }]);
      expect(both.call({ agentIds: ['agt_writer'] })).toBe('recover');
      expect(both.call({ agentIds: ['agt_writer', 'agt_b'] })).toBe('collect#1');
    });

    it('asks once two attempts to get it going did not help, then starts counting again', () => {
      const chat = failed();
      expect(chat.call({ agentIds: ['agt_writer'] }, [{ status: 'error' }])).toBe('collect#1');
      expect(chat.call({ agentIds: ['agt_checker'] }, [{ status: 'error' }])).toBe('collect#1');
      expect(chat.call({ agentIds: ['agt_b'] })).toBe('hold:error');
      expect(chat.run(false)).toMatchObject({ hold: 'error', status: 'waiting' });
      chat.user('try again');
      expect(chat.call({}, [{ status: 'error' }])).toBe('collect#1');
      expect(chat.call()).toBe('recover');
    });

    it('asks right away when the user stopped the member', () => {
      const chat = new Conversation();
      chat.user('write it');
      chat.call({}, [{}, { status: 'error', stopped: true }]);
      expect(chat.call({ agentIds: ['agt_writer'] })).toBe('hold:error');
    });

    it('runs only the one who failed again when the user says so', () => {
      const chat = failed();
      chat.user('try again');
      const plan = chat.plan();
      expect(plan.ok && plan.plan).toMatchObject({ agentIds: ['agt_b'], attempt: 1, retry: true });
      expect(chat.call({}, [{ content: 'facts B' }])).toBe('collect#1');
      expect(chat.call({}, [{}])).toBe('draft#1');
    });
  });

  it('says so while a member at work needs permission for a tool, and only then', () => {
    const chat = new Conversation();
    chat.user('go');
    chat.call({}, [{}, {}]);
    const anchor = chat.messages.find((message) => message.memberAnchor)!;
    anchor.content = '';
    anchor.pluginState = {};
    expect(chat.run(true)!.awaitsApproval).toBe(false);

    anchor.awaitsApproval = true;
    const run = chat.run(true)!;
    expect(run).toMatchObject({ awaitsApproval: true, status: 'running' });
    expect(run.executions[0].members.map((member) => member.awaitsApproval)).toEqual([true, false]);

    // Cut off with the question still open: nobody is left to hear the answer.
    expect(chat.run(false)!.awaitsApproval).toBe(false);
  });

  it('does not take the placeholder of a result for one', () => {
    const chat = new Conversation();
    chat.user('write it');
    chat.call();
    const row = chat.messages.at(-1)!;
    for (const [index, agentId] of ['agt_a', 'agt_b'].entries())
      chat.messages.push({
        content: '...',
        createdAt: row.createdAt,
        id: `anchor-${index}`,
        memberAnchor: { agentId, index },
        parentId: row.id,
        role: 'tool',
      });
    expect(chat.run(true)!.steps[0].status).toBe('running');
    expect(chat.run(true)!.steps[0].members.map((member) => member.status)).toEqual([
      'pending',
      'pending',
    ]);
  });

  it('gives every open part to someone', () => {
    const before = {
      members: ['x', 'y', 'z'].map((agentId) => ({ agentId, status: 'error' })),
    } as FlowExecution;
    expect(findReplaced(before, ['y', 'n1'], 'n1')).toEqual(['x', 'z']);
    expect(findReplaced(before, ['n1', 'n2', 'n3'], 'n2')).toEqual(['y']);
    expect(findReplaced(before, ['y', 'n1'], 'y')).toEqual([]);
  });

  it('lets the user replace a member who failed, or go on without them', () => {
    const failed = () => {
      const chat = new Conversation();
      chat.user('write it');
      chat.call({}, [{}, { status: 'error' }]);
      chat.user('…');
      return chat;
    };
    const replace = failed().plan({ agentIds: ['agt_writer'] });
    expect(replace.ok && replace.plan.agentIds).toEqual(['agt_writer']);
    const skip = failed().plan({ stepId: 'draft' });
    expect(skip.ok && skip.plan.step.id).toBe('draft');
    expect(failed().call({ agentIds: ['agt_stranger'] })).toBe('unknownMember');
  });

  it('stops at the cost limit until the user agrees, then does not ask again in this run', () => {
    const chat = new Conversation();
    chat.limits = { maxCost: 0.25 };
    chat.user('write it');
    chat.call({}, [{ cost: 0.1 }, { cost: 0.2 }]);
    expect(chat.call()).toBe('hold:cost');
    expect(chat.run(false)).toMatchObject({ hold: 'cost', status: 'waiting' });
    expect(chat.call()).toBe('hold:cost');
    chat.user('go on');
    expect(chat.call({}, [{ cost: 1 }])).toBe('draft#1');
    expect(chat.call({}, [{ content: '<verdict>pass</verdict>' }])).toBe('check#1');
  });

  it('counts working time against the limit, not the time the user takes', () => {
    const chat = new Conversation();
    chat.limits = { maxDuration: 0.01 };
    chat.steps = [steps[3], steps[1]];
    chat.user('go');
    chat.call();
    for (let i = 0; i < 20; i += 1) chat.user('hm');
    expect(chat.run(false)!.duration).toBe(0);
    expect(chat.call({}, [{}])).toBe('draft#1');
  });

  it('runs step by step when asked to', () => {
    const chat = new Conversation();
    chat.stepByStep = true;
    chat.user('write it');
    chat.call({}, [{}, {}]);
    expect(chat.run(false)).toMatchObject({ hold: 'stepByStep', status: 'waiting' });
    expect(chat.call()).toBe('hold:stepByStep');
    chat.user('next');
    expect(chat.call({}, [{}])).toBe('draft#1');
  });

  it('redoes an earlier step and everything after it once the user asks', () => {
    const chat = toCheck();
    expect(chat.call({ stepId: 'collect' })).toBe('invalid');
    chat.user('collect again');
    expect(chat.call({ stepId: 'collect' }, [{}, {}])).toBe('collect#2');
    expect(chat.call({}, [{}])).toBe('draft#2');
  });

  it('tries a single step on its own', () => {
    const chat = toCheck();
    chat.user('try only the check');
    expect(chat.call({ only: true, stepId: 'draft' }, [{}])).toBe('draft#1');
    expect(chat.run(false)).toMatchObject({ onlyStepId: 'draft', status: 'completed' });
  });

  it('never starts right after setting the flow up: the user gives the word', () => {
    const context = { flowSteps: steps, flowUpdatedAt: 2000, memberIds: members };
    const early = planFlowStep({ newRun: true }, { ...context, userSpokeAt: 1000 });
    expect(early.ok ? undefined : early.refusal.code).toBe('justSet');
    expect(planFlowStep({}, { ...context, userSpokeAt: 3000 }).ok).toBe(true);
  });

  it('keeps whoever stepped in when the work is sent back', () => {
    const chat = new Conversation();
    chat.steps = [
      steps[0],
      { ...steps[2], onFail: { backTo: 'collect', maxRetries: 1 } },
      steps[3],
    ];
    chat.user('collect');
    chat.call({}, [{ content: 'a1' }, { status: 'error' }]);
    chat.call();
    chat.user('let the writer do it');
    chat.call({ agentIds: ['agt_writer'] }, [{ content: 'w1' }]);
    chat.call({}, [{ content: '<verdict>fail</verdict>' }]);
    const again = chat.plan();
    expect(again.ok && again.plan).toMatchObject({
      agentIds: ['agt_a', 'agt_writer'],
      attempt: 2,
      step: { id: 'collect' },
    });
  });

  it('keeps what the others delivered when only one member does its part again', () => {
    const chat = new Conversation();
    chat.steps = [steps[0], steps[3]];
    chat.user('collect');
    chat.call({}, [{ content: 'a1' }, { content: 'b1' }]);
    chat.call();
    chat.user('b is too long');
    expect(chat.call({ agentIds: ['agt_b'], stepId: 'collect' }, [{ content: 'b2' }])).toBe(
      'collect#2',
    );
    expect(chat.run()!.steps[0].members.map((member) => member.content)).toEqual(['a1', 'b2']);
  });

  it('asks when a check gives no verdict', () => {
    const chat = toCheck();
    chat.call({}, [{ content: 'looks ok I guess' }]);
    expect(chat.call()).toBe('hold:unclear');
    chat.user('fine, go on');
    expect(chat.call()).toBe('approve#1');
  });

  describe('when the leader asks in its own words instead of calling the confirm step', () => {
    const toQuestion = () => {
      const chat = toCheck();
      chat.call({}, [{ content: '<verdict>pass</verdict>' }]);
      chat.leader('It passes. Which title do you want?');
      return chat;
    };

    it('waits for the user at that step', () => {
      const chat = toQuestion();
      const run = chat.run(false)!;
      expect(run).toMatchObject({ currentIndex: 3, hold: 'confirm', status: 'waiting' });
      expect(run.steps.map((item) => item.status)).toEqual([
        'completed',
        'completed',
        'completed',
        'waiting',
        'pending',
      ]);
    });

    it('lets the leader still call the step while it is working', () => {
      const chat = toQuestion();
      expect(chat.run(true)).toMatchObject({ currentIndex: 2, status: 'running' });
      expect(chat.call()).toBe('approve#1');
    });

    it('goes on after the answer without asking twice', () => {
      const chat = toQuestion();
      chat.user('the first one');
      expect(chat.call()).toBe('publish#1');
    });
  });

  it('counts a run that was cut off as stopped and can pick it up again', () => {
    const chat = new Conversation();
    chat.user('write it');
    chat.call();
    expect(chat.run(false)).toMatchObject({ status: 'stopped' });
    chat.user('go on');
    const plan = chat.plan();
    expect(plan.ok && plan.plan).toMatchObject({ agentIds: ['agt_a', 'agt_b'], retry: true });
  });

  it('tells a run that was stopped from a member that was', () => {
    const chat = new Conversation();
    chat.user('write it');
    chat.call({}, [{ content: 'a1' }, { status: 'error', stopped: true }]);
    // Nobody spoke after it: the whole run was stopped.
    const run = chat.run(false)!;
    expect(run).toMatchObject({ hold: undefined, status: 'stopped' });
    expect(run.steps[0].status).toBe('stopped');

    // The leader reports the one member that was stopped and asks.
    chat.leader('b was stopped, what now?');
    expect(chat.run(false)).toMatchObject({ hold: 'error', status: 'waiting' });
  });

  it('is complete when the user agrees to a last step that asks them', () => {
    const chat = new Conversation();
    chat.steps = [steps[1], steps[3]];
    chat.user('write it');
    chat.call({}, [{}]);
    chat.call();
    expect(chat.run(false)!.status).toBe('waiting');
    chat.user('good');
    expect(chat.run(false)!.status).toBe('completed');
  });

  it('makes the leader deliver its own step before going on', () => {
    const chat = new Conversation();
    chat.steps = [steps[4], steps[1]];
    chat.user('write it');
    expect(chat.call()).toBe('publish#1');
    expect(chat.call()).toBe('busy');
    chat.leader('my part');
    expect(chat.call({}, [{}])).toBe('draft#1');
  });
});

describe('verdict', () => {
  it('reads the last verdict and hides it from people', () => {
    expect(parseVerdict('<verdict>fail</verdict> then <verdict> PASS </verdict>')).toBe('pass');
    expect(parseVerdict('all good\n\n**Verdict: pass**')).toBe('pass');
    expect(parseVerdict('the verdict: pass or fail is up to you\nhm')).toBe('unknown');
    expect(stripVerdict('ok\n\n<verdict>pass</verdict>')).toBe('ok');
    // Left the marker out, but could not be clearer.
    expect(parseVerdict('不通过。第二段有「最」字')).toBe('fail');
    expect(parseVerdict('**通过。** 三条全部满足')).toBe('pass');
    expect(parseVerdict('Fail: the price has no source')).toBe('fail');
    expect(parseVerdict('通过率是 80%，还差一点')).toBe('unknown');
    expect(stripVerdict('ok\n**Verdict: pass**')).toBe('ok');
  });
});

describe('flow config', () => {
  it('turns step numbers into ids and fills in what is missing', () => {
    const { errors, steps: result } = normalizeFlowSteps(
      [
        { agentIds: ['agt_a'], title: 'Collect' },
        { agentIds: ['agt_writer'], id: 'draft', title: 'Draft' },
        {
          agentIds: ['agt_checker'],
          inputs: [1, 'draft'],
          onFail: { backTo: 2 },
          passCriteria: 'has sources',
          title: 'Check',
        },
        { title: 'Approve', type: 'confirm' },
      ],
      members,
    );
    expect(errors).toEqual([]);
    expect(result[0]).toEqual({
      agentIds: ['agt_a'],
      id: 'step-1',
      title: 'Collect',
      type: 'agents',
    });
    expect(result[2]).toMatchObject({
      inputs: ['step-1', 'draft'],
      onFail: { backTo: 'draft', maxRetries: 2 },
    });
  });

  it('names what is wrong', () => {
    const { errors } = normalizeFlowSteps(
      [
        { agentIds: ['agt_x'], title: 'A' },
        { agentIds: [], title: 'B', type: 'agents' },
        { agentIds: ['agt_a'], onFail: { backTo: 9 }, passCriteria: 'x', title: 'C' },
      ],
      members,
    );
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain('agt_x');
  });

  it('lists what an edit changed', () => {
    const after = steps
      .filter((step) => step.id !== 'publish')
      .map((step) => (step.id === 'check' ? { ...step, passCriteria: 'official price' } : step));
    const changes = diffFlowConfig(
      { flow: { steps }, limits: { maxCost: 2 } },
      {
        flow: { stepByStep: true, steps: [...after, { id: 'n', title: 'New', type: 'leader' }] },
        limits: { maxCost: 1 },
      },
    );
    expect(changes.map((change) => change.kind)).toEqual([
      'changed',
      'added',
      'removed',
      'stepByStep',
      'limit',
    ]);
    expect(diffFlowConfig({ flow: { steps } }, { flow: { steps } })).toEqual([]);
  });
});
