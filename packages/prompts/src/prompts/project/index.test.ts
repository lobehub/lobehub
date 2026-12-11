import { describe, expect, it } from 'vitest';

import {
  buildCoordinatorHandoffPrompt,
  buildProjectContextPrompt,
  HETERO_ARTBOARD_RULES,
} from './index';

const input = {
  knowledgeBases: [
    { description: 'Brand voice and tone', id: 'kb_style', name: 'Style guide' },
    { id: 'kb_research', name: 'Research' },
  ],
  members: [
    {
      agentId: 'agt_coord',
      responsibility: 'Leads the launch',
      role: 'coordinator',
      title: 'Coordinator',
    },
    { agentId: 'agt_writer', responsibility: 'Drafts copy', role: 'copywriter', title: 'Writer' },
    { agentId: 'agt_blank', title: null },
  ],
  openTasks: [
    {
      assigneeAgentId: 'agt_writer',
      identifier: 'APO-2',
      name: 'Draft post',
      priority: 2,
      status: 'running',
    },
    { identifier: 'APO-3', name: null, priority: 0, status: 'backlog' },
  ],
  project: {
    coordinatorAgentId: 'agt_coord',
    description: '  Ship the autumn launch  ',
    identifier: 'APO',
    name: 'Apollo',
    status: 'active',
  },
  totalOpenTasks: 5,
};

describe('buildProjectContextPrompt', () => {
  it('gives the coordinator the roster, knowledge, open work and its delegation rules', () => {
    expect(buildProjectContextPrompt({ ...input, currentAgentId: 'agt_coord' })).toMatchSnapshot();
  });

  it('points hand-off messages at Channels only when the run can message them', () => {
    const rule = 'privately with `sendMessage`';
    expect(buildProjectContextPrompt({ ...input, currentAgentId: 'agt_coord' })).not.toContain(
      rule,
    );
    const prompt = buildProjectContextPrompt({
      ...input,
      channelMessaging: true,
      currentAgentId: 'agt_coord',
    });
    expect(prompt).toContain(rule);
    expect(prompt.indexOf(rule)).toBeLessThan(prompt.indexOf('</coordination_rules>'));
  });

  // "Have Cook do X" asked in a Channel was turned into a task run in its own topic, out of the
  // Channel's sight; the coordinator relays it in the project's group Channel, where the team
  // works, even when asked in a direct conversation, and keeps tasks for tracked work.
  it("relays a hand-off in the project's group Channel before creating a task for it", () => {
    const prompt = buildProjectContextPrompt({
      ...input,
      channelMessaging: true,
      currentAgentId: 'agt_coord',
      project: { ...input.project, id: 'prj_1' },
    });
    const relay = prompt.indexOf("relay it in the project's group Channel");
    const dm = prompt.indexOf('Only when no group Channel of this project has that member');
    const task = prompt.indexOf('Create tasks with `createTask` / `createTasks` only when');

    expect(prompt).toContain('<project id="prj_1"');
    expect(relay).toBeGreaterThan(-1);
    expect(prompt).toContain('a direct conversation included');
    expect(prompt).toContain("`projectId` this project's id");
    expect(prompt).toContain("then `postMessage` to it with `@` and the member's name");
    expect(prompt).toContain('Do not @mention it only where you are answering');
    expect(dm).toBeGreaterThan(relay);
    expect(task).toBeGreaterThan(dm);
    expect(prompt).not.toContain('When the user asks for work that should be planned');
    expect(prompt.match(/<coordination_rules>/g)).toHaveLength(1);

    const outsideChannel = buildProjectContextPrompt({ ...input, currentAgentId: 'agt_coord' });
    expect(outsideChannel).toContain('When the user asks for work that should be planned');
    expect(outsideChannel).not.toContain("relay it in the project's group Channel");
  });

  it('marks a member agent and leaves the coordination rules out', () => {
    const prompt = buildProjectContextPrompt({ ...input, currentAgentId: 'agt_writer' });

    expect(prompt).toContain('Writer (agt_writer): copywriter — Drafts copy [you]');
    expect(prompt).toContain('Coordinator (agt_coord): coordinator — Leads the launch');
    expect(prompt).not.toContain('<coordination_rules>');
  });

  it('introduces a named member by its name with its role behind it', () => {
    const prompt = buildProjectContextPrompt({
      ...input,
      currentAgentId: 'agt_writer',
      members: [
        ...input.members.filter(({ agentId }) => agentId !== 'agt_writer'),
        { agentId: 'agt_writer', name: 'Justin', role: 'copywriter', title: 'Writer' },
      ],
      openTasks: [
        { assigneeAgentId: 'agt_writer', identifier: 'APO-2', priority: 2, status: 'running' },
      ],
    });

    expect(prompt).toContain('Justin (Writer) (agt_writer): copywriter [you]');
    // An assigned task names the same agent the roster does.
    expect(prompt).toContain('— Justin (Writer) (agt_writer)');
    expect(prompt).not.toMatch(/- Writer \(agt_writer\)/);
  });

  it('leaves the identifier out for a project without its own prefix', () => {
    const prompt = buildProjectContextPrompt({
      ...input,
      currentAgentId: 'agt_coord',
      project: { ...input.project, identifier: null },
    });

    expect(prompt).toContain('<project status="active">Apollo</project>');
    expect(prompt).not.toContain('identifier=');
  });

  it('omits empty knowledge and says there is no open work', () => {
    const prompt = buildProjectContextPrompt({
      ...input,
      currentAgentId: 'agt_coord',
      knowledgeBases: [],
      openTasks: [],
      project: { ...input.project, description: null },
      totalOpenTasks: 0,
    });

    expect(prompt).not.toContain('<knowledge_bases');
    expect(prompt).not.toContain('<description>');
    expect(prompt).toContain('<open_tasks total="0">\n  (none)\n</open_tasks>');
  });

  it('lists the runners in priority order and the environment they prepare', () => {
    const prompt = buildProjectContextPrompt({
      ...input,
      currentAgentId: 'agt_coord',
      environment: {
        bootstrapCommand: 'pnpm install',
        envNames: ['REGION'],
        notes: 'dev needs 8 GB of memory',
        repositories: [
          { ref: 'main', setupCommand: 'pnpm i', url: 'https://github.com/lobehub/lobe-pet' },
        ],
      },
      runners: [
        {
          kind: 'device',
          name: 'Mac Pro',
          online: true,
          path: '/Users/lin/code',
          platform: 'darwin',
        },
        { kind: 'sandbox' },
        { kind: 'device', name: 'Lin-PC', path: 'C:\\code' },
      ],
    });

    expect(prompt).toContain(
      '  1. Device "Mac Pro" (darwin, online) — workspace folder: /Users/lin/code',
    );
    expect(prompt).toMatch(/ {2}2\. Cloud sandbox/);
    expect(prompt).toContain('3. Device "Lin-PC" (presence unknown)');
    expect(prompt).toContain('    - https://github.com/lobehub/lobe-pet (ref main; setup: pnpm i)');
    expect(prompt).toContain('<setup>pnpm install</setup>');
    expect(prompt).toContain('<variables only_in="cloud sandbox">REGION</variables>');
    expect(prompt).toContain('dev needs 8 GB of memory');
  });

  it('never puts a variable value into the prompt', () => {
    const prompt = buildProjectContextPrompt({
      ...input,
      currentAgentId: 'agt_coord',
      environment: { envNames: ['API_TOKEN'], repositories: [] },
    });

    expect(prompt).toContain('<variables only_in="cloud sandbox">API_TOKEN</variables>');
    expect(prompt).not.toContain('API_TOKEN=');
  });

  it('leaves runners and environment out when there is nothing to say', () => {
    const prompt = buildProjectContextPrompt({
      ...input,
      currentAgentId: 'agt_coord',
      environment: { repositories: [] },
      runners: [],
    });

    expect(prompt).not.toContain('<runners');
    expect(prompt).not.toContain('<environment');
  });
});

describe('buildCoordinatorHandoffPrompt', () => {
  it('carries only the hand-off rules, scoped to the coordinated project', () => {
    const prompt = buildCoordinatorHandoffPrompt({ project: { id: 'prj_1', name: 'Lobot' } });

    expect(prompt).toContain('<project id="prj_1"');
    expect(prompt).toContain('this conversation is not part of it');
    expect(prompt).toContain("relay it in the project's group Channel");
    expect(prompt).toContain('Only when no group Channel of this project has that member');
    expect(prompt).not.toContain('createTask');
    expect(prompt.match(/<coordination_rules>/g)).toHaveLength(1);
  });
});

describe('HETERO_ARTBOARD_RULES', () => {
  it('sends design work to the project artboard instead of an outside canvas', () => {
    expect(HETERO_ARTBOARD_RULES.startsWith('<artboard_rules>')).toBe(true);
    expect(HETERO_ARTBOARD_RULES.endsWith('</artboard_rules>')).toBe(true);
    expect(HETERO_ARTBOARD_RULES).toContain('claude.ai Artifact');
    expect(HETERO_ARTBOARD_RULES).toContain('lh artboard files write');
    expect(HETERO_ARTBOARD_RULES).toContain('LOBEHUB_CLI');
  });

  it("asks for the artboard's link in the reply so the app can open it", () => {
    expect(HETERO_ARTBOARD_RULES).toContain("put the artboard's link");
    expect(HETERO_ARTBOARD_RULES).toContain('as the bare URL');
    expect(HETERO_ARTBOARD_RULES).not.toContain('name the artboard and say');
  });
});
