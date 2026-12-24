import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';

import { AgentDocumentModel, PolicyLoad } from '@/database/models/agentDocuments';
import { CompressionRepository } from '@/database/repositories/compression';
import {
  agents,
  agentsFiles,
  agentShares,
  agentSkills,
  agentsKnowledgeBases,
  chatGroups,
  chatGroupsAgents,
  devices,
  documents,
  files,
  knowledgeBases,
  messagePlugins,
  messages,
  messagesFiles,
  tasks,
  threads,
  topics,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { AiAgentService } from '@/server/services/aiAgent';
import { queueFollowUp } from '@/server/services/aiAgent/steerQueue/followUps';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import type { openVendor, Reply } from './vendor.testHelper';

export const now = new Date('2026-03-04T05:06:07Z');

export interface Place {
  agentId: string;
  db: LobeChatDatabase;
  /**
   * An ID of this run. Both engines keep facts under these outside of the
   * database, so no two runs may share one.
   */
  id: (name: string) => string;
  topicId: string;
  userId: string;
  vendor: Awaited<ReturnType<typeof openVendor>>;
}

export interface Scenario {
  agent?: Partial<typeof agents.$inferInsert>;
  /** A second message, sent once the first one is answered. */
  next?: Partial<InternalExecAgentParams>;
  /** Adds rows before the message is sent, and says what is sent with it. */
  prepare?: () => Promise<Partial<InternalExecAgentParams> | void>;
  replies: Reply[];
  send?: Partial<InternalExecAgentParams>;
  service?: ConstructorParameters<typeof AiAgentService>[2];
  /** How many summaries of the history the turns make. */
  summaries?: number;
}

const call = (id: string, name: string, args: unknown): Reply => ({ calls: [{ args, id, name }] });
const activate = (id: string, ...identifiers: string[]) =>
  call(id, 'lobe-activator____activateTools', { identifiers });
const calculate = (id: string): Reply => ({
  ...call(id, 'builtin-calculator____calculate', { expression: '6 * 7' }),
  text: 'Let me calculate.',
});
const answer = { text: 'It is 42.' };
/** A tool is offered once the model activated it. */
const calculation = [activate('call_0', 'builtin-calculator'), calculate('call_1'), answer];
const agentMode = { chatConfig: { enableAgentMode: true } };
const sandboxed = {
  ...agentMode,
  agencyConfig: { executionTarget: 'sandbox' as const },
  plugins: ['lobe-cloud-sandbox', 'builtin-calculator'],
};
const dates = { createdAt: now, updatedAt: now };

/** Rows of a conversation that ended a while ago, one following from the other. */
const past = async (
  { agentId, db, id, topicId, userId }: Place,
  rows: {
    content: string;
    role: 'assistant' | 'tool' | 'user';
    state?: Record<string, unknown>;
    tool?: {
      apiName: string;
      arguments: string;
      id: string;
      identifier: string;
      thoughtSignature?: string;
    };
  }[],
) => {
  const payload = (tool: object) => ({ ...tool, type: 'builtin' as const });
  await db.insert(messages).values(
    rows.map(({ content, role, tool }, index) => {
      const time = new Date(now.getTime() - 600_000 + (index + 1) * 1000);
      return {
        agentId,
        content,
        createdAt: time,
        id: id(`msg_${index + 1}`),
        parentId: index > 0 ? id(`msg_${index}`) : undefined,
        role,
        tools: role === 'assistant' && tool ? [payload(tool)] : undefined,
        topicId,
        updatedAt: time,
        userId,
      };
    }),
  );
  const plugins = rows.flatMap(({ role, state, tool }, index) =>
    role === 'tool' && tool
      ? [
          {
            ...payload({ ...tool, thoughtSignature: undefined }),
            id: id(`msg_${index + 1}`),
            state,
            toolCallId: tool.id,
            userId,
          },
        ]
      : [],
  );
  if (plugins.length > 0) await db.insert(messagePlugins).values(plugins);
};

/** Two finished rounds, one of them with a tool. */
const earlier = (place: Place) => {
  const tool = {
    apiName: 'calculate',
    arguments: '{"expression":"1 + 1"}',
    id: 'call_old',
    identifier: 'lobe-calculator',
    thoughtSignature: 'c2lnbmF0dXJl',
  };
  return past(place, [
    { content: 'Hello', role: 'user' },
    { content: 'Hi.', role: 'assistant' },
    { content: 'What is 1 + 1?', role: 'user' },
    { content: '', role: 'assistant', tool },
    { content: '2', role: 'tool', tool },
    { content: 'It is 2.', role: 'assistant' },
  ]);
};

/** A round in which the model activated a tool by its former name. */
const activatedBefore = (place: Place) => {
  const tool = {
    apiName: 'activateTools',
    arguments: '{"identifiers":["lobe-calculator"]}',
    id: 'call_old',
    identifier: 'lobe-activator',
  };
  const state = { activatedTools: [{ identifier: 'lobe-calculator', name: 'Calculator' }] };
  return past(place, [
    { content: 'Get ready to calculate.', role: 'user' },
    { content: '', role: 'assistant', tool },
    { content: 'Successfully activated tools.', role: 'tool', state, tool },
    { content: 'Ready.', role: 'assistant' },
  ]);
};

/** Two rounds that activated tools, one of which no longer exists. */
const activatedOften = (place: Place) => {
  const activation = (id: string, ...identifiers: string[]) => ({
    state: { activatedTools: identifiers.map((identifier) => ({ identifier, name: identifier })) },
    tool: {
      apiName: 'activateTools',
      arguments: JSON.stringify({ identifiers }),
      id,
      identifier: 'lobe-activator',
    },
  });
  const first = activation('call_old_1', 'builtin-calculator', 'gone');
  const second = activation('call_old_2', 'lobe-agent-management', 'builtin-calculator');
  return past(place, [
    { content: 'Get ready to calculate.', role: 'user' },
    { content: '', role: 'assistant', tool: first.tool },
    { content: 'Successfully activated tools.', role: 'tool', ...first },
    { content: 'Ready.', role: 'assistant' },
    { content: 'And to manage agents.', role: 'user' },
    { content: '', role: 'assistant', tool: second.tool },
    { content: 'Successfully activated tools.', role: 'tool', ...second },
    { content: 'Ready again.', role: 'assistant' },
  ]);
};

const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
/** Without content it is a picture. */
const addFile = async ({ db, id, userId, vendor }: Place, name: string, content?: string) => {
  const fileId = id(`file_${name.split('.')[0]}`);
  const type = content === undefined ? 'image/png' : 'text/plain';
  const key = `files/${fileId}/${name}`;
  const bytes = content === undefined ? pixel : Buffer.from(content);
  for (const path of [`/f/${fileId}`, `/${key}`]) vendor.files.set(path, { bytes, type });
  await db.insert(files).values({
    ...dates,
    fileType: type,
    id: fileId,
    name,
    size: bytes.length,
    url: key,
    userId,
  });
  if (content !== undefined)
    await db.insert(documents).values({
      ...dates,
      content,
      fileId,
      fileType: type,
      filename: name,
      id: id(`docs_${name.split('.')[0]}`),
      source: key,
      sourceType: 'file',
      title: name,
      totalCharCount: content.length,
      totalLineCount: 1,
      userId,
    });
  return fileId;
};

/** Another tab adds a file to the conversation, aside from its main branch. */
const upload = async (place: Place, name: string) => {
  const { agentId, db, id, topicId, userId } = place;
  const fileId = await addFile(place, name);
  const [threadId, messageId] = [id(`thd_${name}`), id(`msg_${name}`)];
  await db.insert(threads).values({ ...dates, id: threadId, topicId, type: 'standalone', userId });
  await db
    .insert(messages)
    .values({ ...dates, agentId, id: messageId, role: 'user', threadId, topicId, userId });
  await db.insert(messagesFiles).values({ fileId, messageId, userId });
};

/** The user writes again while the run is at work. */
const interrupt = async ({ agentId, db, id, topicId, userId }: Place, prompt: string) => {
  const outcome = await queueFollowUp(
    { db, userId },
    {
      followUpMode: 'steer',
      id: id('entry'),
      request: {
        agentId,
        appContext: { topicId },
        clientIds: {
          assistantMessageId: id('msg_answer_steer'),
          userMessageId: id('msg_question_steer'),
        },
        prompt,
        userInterventionConfig: { approvalMode: 'headless' },
      } as never,
      scope: { threadId: null, topicId, userId },
    },
  );
  if (!outcome.queued) throw new Error(`The run did not take the message: ${outcome.reason}`);
};

/** The same rounds, with a summary in their place. */
const summarized = async (place: Place) => {
  await earlier(place);
  const { db, id, topicId, userId } = place;
  await new CompressionRepository(db, userId).createCompressionGroup({
    content: 'They greeted each other and added 1 and 1.',
    messageIds: [1, 2, 3, 4, 5, 6].map((index) => id(`msg_${index}`)),
    metadata: {},
    topicId,
  });
};

/** A document that the prompt only names. */
const write = ({ agentId, db, userId }: Place, name: string) =>
  new AgentDocumentModel(db, userId).create(agentId, name, 'Notes', {
    ...dates,
    policyLoad: PolicyLoad.PROGRESSIVE,
  });

/** More than a request may have before older messages are summarized. */
const tooLong = { text: 'far away '.repeat(50_000), tokens: 100_000 };

const addSkill = ({ db, userId }: Place) =>
  db.insert(agentSkills).values({
    ...dates,
    content: 'Multiply slowly.',
    description: 'How to multiply',
    identifier: 'multiply',
    manifest: { description: 'How to multiply', name: 'multiply' } as never,
    name: 'multiply',
    source: 'user',
    userId,
  });

const addHelper = async ({ agentId, db, id, userId }: Place) => {
  const [{ model, provider }] = await db.select().from(agents).where(eq(agents.id, agentId));
  const helperId = id('agt_helper');
  await db.insert(agents).values({
    id: helperId,
    model,
    provider,
    systemRole: 'You are good with numbers.',
    title: 'Helper',
    userId,
  });
  return helperId;
};

const addDevice = async ({ db, id, userId, vendor }: Place, name = 'device') => {
  const deviceId = id(name);
  await db.insert(devices).values({
    ...dates,
    defaultCwd: '/work',
    deviceId,
    hostname: 'parity',
    identitySource: 'machine-id',
    platform: 'darwin',
    userId,
  });
  vendor.devices.push(deviceId);
};

/** What every vendor's format has to carry. */
export const basics: Record<string, (place: Place) => Scenario> = {
  'tools activated in several earlier turns, and one more now': (place) => ({
    agent: agentMode,
    prepare: () => activatedOften(place),
    replies: [
      calculate('call_1'),
      activate('call_2', 'builtin-calculator', 'lobe-creds'),
      calculate('call_3'),
      answer,
    ],
  }),
  'a tool call after earlier messages': (place) => ({
    prepare: () => earlier(place),
    replies: calculation,
  }),
  'a tool call in agent mode': () => ({ agent: agentMode, replies: calculation }),
  'plain chat': () => ({ replies: [answer] }),
  'settings of the model': () => ({
    agent: {
      chatConfig: {
        enableAdaptiveThinking: true,
        enableReasoning: true,
        enableReasoningEffort: true,
        reasoningBudgetToken: 2048,
        reasoningEffort: 'high',
        thinkingBudget: 2048,
      },
      params: { frequency_penalty: 0.2, max_tokens: 4096, temperature: 0.3, top_p: 0.9 },
    },
    replies: [answer],
  }),
};

/** The agent leads a group of helpers and asks them to speak, one after the other. */
const speakingMembers =
  (...members: { replies: Reply[]; role: string }[]) =>
  (place: Place): Scenario => {
    const { agentId, db, id, topicId, userId } = place;
    const groupId = id('cg_parity');
    const memberId = (index: number) => id(`agt_member${index}`);
    return {
      prepare: async () => {
        const [{ model, provider }] = await db.select().from(agents).where(eq(agents.id, agentId));
        await db.insert(chatGroups).values({ id: groupId, title: 'Numbers', userId });
        await db.update(topics).set({ groupId }).where(eq(topics.id, topicId));
        await db.insert(chatGroupsAgents).values({
          agentId,
          chatGroupId: groupId,
          order: 0,
          role: 'supervisor',
          userId,
        });
        for (const [index, { role }] of members.entries()) {
          await db.insert(agents).values({
            id: memberId(index),
            model,
            provider,
            systemRole: role,
            title: `Member ${index}`,
            userId,
          });
          await db.insert(chatGroupsAgents).values({
            agentId: memberId(index),
            chatGroupId: groupId,
            order: index + 1,
            role: 'participant',
            userId,
          });
        }
      },
      replies: [
        ...members.flatMap(({ replies }, index) => [
          call(`call_${index}`, 'builtin-group-management____speak', {
            agentId: memberId(index),
            instruction: 'Compute it.',
          }),
          ...replies,
        ]),
        answer,
      ],
      send: { appContext: { groupId, topicId } },
    };
  };

/** What a conversation can be made of. */
export const scenarios: Record<string, (place: Place) => Scenario> = {
  'a bot': () => ({
    replies: calculation,
    send: {
      botContext: {
        applicationId: 'app',
        platform: 'telegram',
        platformThreadId: 'telegram:1',
      } as never,
      botPlatformContext: { platformName: 'Telegram', supportsMarkdown: false } as never,
      interactiveStart: false,
      trigger: RequestTrigger.Bot,
    },
  }),
  'a compressed history': (place) => ({
    prepare: () => summarized(place),
    replies: [answer],
  }),
  // The summary is older than the turn, so what was listed for it stays.
  'a compressed history, and new files and documents meanwhile': (place) => ({
    agent: sandboxed,
    prepare: async () => {
      await summarized(place);
      await upload(place, 'first.png');
      await write(place, 'first.md');
    },
    replies: [
      {
        ...calculate('call_0'),
        meanwhile: async () => {
          await upload(place, 'second.png');
          await write(place, 'second.md');
        },
      },
      calculate('call_1'),
      answer,
    ],
  }),
  'a device nobody chose': (place) => ({
    agent: agentMode,
    prepare: () => addDevice(place),
    replies: [answer],
  }),
  'a device the model picks': (place) => ({
    agent: agentMode,
    prepare: async () => {
      await addDevice(place);
      await addDevice(place, 'laptop');
    },
    replies: [
      activate('call_a', 'lobe-remote-device'),
      call('call_0', 'lobe-remote-device____activateDevice', { deviceId: place.id('laptop') }),
      call('call_1', 'lobe-local-system____runCommand', {
        command: 'echo 42',
        description: 'Say it',
      }),
      // It may change its mind.
      call('call_2', 'lobe-remote-device____activateDevice', { deviceId: place.id('device') }),
      call('call_3', 'lobe-local-system____runCommand', {
        command: 'echo 42',
        description: 'Say it there',
      }),
      answer,
    ],
  }),
  'a device the agent is bound to': (place) => ({
    agent: {
      ...agentMode,
      agencyConfig: { boundDeviceId: place.id('device'), executionTarget: 'device' },
    },
    prepare: () => addDevice(place),
    replies: [
      activate('call_0', 'lobe-local-system'),
      call('call_1', 'lobe-local-system____runCommand', {
        command: 'echo 42',
        description: 'Say it',
      }),
      answer,
    ],
  }),
  'a device where a command fails and another one says very much': (place) => ({
    agent: {
      ...agentMode,
      agencyConfig: { boundDeviceId: place.id('device'), executionTarget: 'device' },
    },
    prepare: () => addDevice(place),
    replies: [
      activate('call_0', 'lobe-local-system'),
      call('call_1', 'lobe-local-system____runCommand', {
        command: 'cat no-such-file',
        description: 'Read it',
      }),
      call('call_2', 'lobe-local-system____runCommand', {
        command: 'seq 1 9000',
        description: 'Count',
      }),
      answer,
    ],
  }),
  'a group and a member that speaks': speakingMembers({
    replies: [{ text: 'I say 42.' }],
    role: 'You are good with numbers.',
  }),
  'a group and two members that speak in turn': speakingMembers(
    { replies: [{ text: 'I say 42.' }], role: 'You are good with numbers.' },
    { replies: [{ text: 'I say 6 times 7.' }], role: 'You check what others say.' },
  ),
  'a history longer than the agent takes': (place) => ({
    agent: { chatConfig: { enableHistoryCount: true, historyCount: 2 } },
    prepare: () => earlier(place),
    replies: calculation,
  }),
  'a tool the model asks for by what it does': () => ({
    agent: agentMode,
    replies: [activate('call_0', 'calculate'), calculate('call_1'), answer],
  }),
  'a sandbox that gets files meanwhile': (place) => ({
    agent: sandboxed,
    prepare: () => upload(place, 'first.png'),
    replies: [
      {
        ...activate('call_0', 'builtin-calculator'),
        meanwhile: () => upload(place, 'second.png'),
      },
      calculate('call_1'),
      answer,
      calculate('call_2'),
      { ...calculate('call_3'), meanwhile: () => upload(place, 'third.png') },
      answer,
    ],
    next: { prompt: 'And 7 times 6?' },
  }),
  'a sandbox that gets files while the engine refuses a call': (place) => ({
    agent: sandboxed,
    prepare: () => upload(place, 'first.png'),
    replies: [{ ...calculate('call_0'), meanwhile: () => upload(place, 'second.png') }, answer],
  }),
  'a sandbox that gets files while a device works': (place) => ({
    agent: {
      ...sandboxed,
      agencyConfig: { boundDeviceId: place.id('device'), executionTarget: 'auto' },
    },
    prepare: async () => {
      await addDevice(place);
      await upload(place, 'first.png');
    },
    replies: [
      activate('call_0', 'lobe-local-system'),
      {
        ...call('call_1', 'lobe-local-system____runCommand', {
          command: 'echo 42',
          description: 'Say it',
        }),
        meanwhile: () => upload(place, 'second.png'),
      },
      answer,
    ],
  }),
  'a sandbox that gets files while the user writes again': (place) => ({
    agent: sandboxed,
    prepare: () => upload(place, 'first.png'),
    replies: [
      {
        ...calculate('call_0'),
        meanwhile: async () => {
          await upload(place, 'second.png');
          await interrupt(place, 'And 7 times 6?');
        },
      },
      answer,
    ],
  }),
  'a sandbox that gets files before the run has to finish': (place) => ({
    agent: sandboxed,
    prepare: () => upload(place, 'first.png'),
    replies: [
      { ...calculate('call_0'), meanwhile: () => upload(place, 'second.png') },
      calculate('call_1'),
      answer,
    ],
    // Each answer and its tools are a step of their own.
    send: { maxSteps: 4 },
  }),
  'a history that becomes too long after the sandbox got files': (place) => ({
    agent: sandboxed,
    prepare: async () => {
      await earlier(place);
      await upload(place, 'first.png');
    },
    replies: [
      { ...calculate('call_0'), ...tooLong, meanwhile: () => upload(place, 'second.png') },
      { text: 'They calculated.' },
      { ...calculate('call_1'), meanwhile: () => upload(place, 'third.png') },
      answer,
    ],
    summaries: 1,
  }),
  'a selected skill and more context': (place) => ({
    agent: { ...agentMode, plugins: ['multiply'] },
    prepare: () => addSkill(place).then(() => {}),
    replies: [answer],
    send: {
      additionalContexts: [
        {
          content: { text: 'The page shows 6 x 7.', type: 'text' },
          placement: 'virtual_tail',
          wrapper: { tag: 'page' },
        },
        {
          content: { text: 'Always metric.', type: 'text' },
          placement: 'stable_prefix',
          wrapper: { tag: 'units' },
        },
      ],
      selectedSkillIds: ['multiply'],
    },
  }),
  'a skill of the user': (place) => ({
    agent: { ...agentMode, plugins: ['multiply'] },
    prepare: () => addSkill(place).then(() => {}),
    replies: [call('call_1', 'builtin-skills____activateSkill', { name: 'multiply' }), answer],
  }),
  'a sub-agent': () => ({
    agent: agentMode,
    replies: [
      activate('call_0', 'lobe-agent'),
      call('call_1', 'lobe-agent____callSubAgent', {
        description: 'Multiply',
        instruction: 'Compute 6 * 7.',
      }),
      { text: 'The product is 42.' },
      answer,
    ],
  }),
  'a task': ({ agentId, db, id, userId }) => ({
    agent: agentMode,
    prepare: async () => {
      const taskId = id('task_parity');
      await db.insert(tasks).values({
        ...dates,
        assigneeAgentId: agentId,
        createdByUserId: userId,
        id: taskId,
        identifier: 'T-1',
        instruction: 'Compute 6 * 7.',
        name: 'Multiply',
        seq: 1,
      });
      return { taskId };
    },
    replies: calculation,
    send: {
      additionalPluginIds: ['lobe-task'],
      interactiveStart: false,
      trigger: RequestTrigger.Task,
    },
  }),
  'a tool activated in an earlier turn, which had another name then': (place) => ({
    agent: agentMode,
    prepare: () => activatedBefore(place),
    // The model does not have to activate it again.
    replies: [calculate('call_1'), answer],
  }),
  'a tool the model did not activate': () => ({
    agent: { plugins: ['lobe-calculator'] },
    replies: [calculate('call_1'), answer],
  }),
  'a visitor of a share': ({ agentId, db, id, topicId }) => ({
    agent: { ...agentMode, plugins: ['builtin-calculator'] },
    prepare: async () => {
      const shareConfig = { toolGrants: [{ identifier: 'builtin-calculator' }] };
      const senderId = id('user_visitor');
      await db.insert(users).values({ id: senderId });
      await db
        .update(topics)
        .set({ senderId, trigger: RequestTrigger.AgentShare })
        .where(eq(topics.id, topicId));
      const [{ shareId }] = await db
        .insert(agentShares)
        .values({ agentId, shareConfig, visibility: 'link' })
        .returning({ shareId: agentShares.id });
      const gate = { agentId, canUseDevice: false, shareConfig, shareId };
      return { shareGate: { ...gate, visitorUserId: senderId } as never };
    },
    replies: calculation,
    send: { trigger: RequestTrigger.AgentShare },
    service: { includeShareVisitor: true },
  }),
  'an evaluation': () => ({
    agent: agentMode,
    replies: calculation,
    send: {
      evalContext: { envPrompt: 'You are in a test.', sessionDate: '2025-01-02' },
      evalRuntime: { allowedTools: ['lobe-activator', 'builtin-calculator'] },
      interactiveStart: false,
      trigger: RequestTrigger.Eval,
    },
  }),
  'another agent mentioned': (place) => ({
    agent: agentMode,
    prepare: () => addHelper(place).then(() => {}),
    replies: [answer],
    send: { mentionedAgents: [{ id: place.id('agt_helper'), name: 'Helper' }] },
  }),
  'calls of one step that each change the context': () => ({
    agent: agentMode,
    replies: [
      activate('call_0', 'lobe-agent'),
      {
        calls: [
          ...call('call_1', 'lobe-agent____createTodos', { adds: ['Think', 'Answer'] }).calls!,
          ...activate('call_2', 'lobe-agent-management').calls!,
        ],
      },
      answer,
    ],
  }),
  'documents of the agent': ({ agentId, db, userId }) => ({
    agent: agentMode,
    prepare: async () => {
      const model = new AgentDocumentModel(db, userId);
      await model.create(agentId, 'rules.md', 'Be brief.', {
        ...dates,
        policyLoad: PolicyLoad.ALWAYS,
      });
      await model.create(agentId, 'notes.md', 'Notes', {
        ...dates,
        policyLoad: PolicyLoad.PROGRESSIVE,
      });
    },
    replies: calculation,
  }),
  'documents and skills from before the history became too long': (place) => ({
    agent: { ...agentMode, plugins: ['multiply', 'builtin-calculator'] },
    next: { prompt: 'And 7 times 6?' },
    prepare: () => write(place, 'first.md').then(() => {}),
    replies: [
      // The second message is told of these.
      {
        ...answer,
        meanwhile: async () => {
          await write(place, 'second.md');
          await addSkill(place);
        },
      },
      { ...calculate('call_0'), ...tooLong, meanwhile: () => write(place, 'third.md') },
      { text: 'They calculated.' },
      calculate('call_1'),
      answer,
    ],
    summaries: 1,
  }),
  'images and files': (place) => ({
    prepare: async () => {
      await earlier(place);
      const { db, id, userId } = place;
      const fileId = await addFile(place, 'old.png');
      await db.insert(messagesFiles).values({ fileId, messageId: id('msg_3'), userId });
      return {
        fileIds: [
          await addFile(place, 'new.png'),
          await addFile(place, 'numbers.txt', 'The numbers are 6 and 7.'),
        ],
      };
    },
    replies: calculation,
  }),
  'knowledge of the agent': (place) => ({
    prepare: async () => {
      const { agentId, db, id, userId } = place;
      const fileId = await addFile(place, 'six.txt', 'Six is a number.');
      const knowledgeBaseId = id('kb_parity');
      await db.insert(agentsFiles).values({ agentId, enabled: true, fileId, userId });
      await db
        .insert(knowledgeBases)
        .values({ description: 'All about numbers', id: knowledgeBaseId, name: 'Numbers', userId });
      await db
        .insert(agentsKnowledgeBases)
        .values({ agentId, enabled: true, knowledgeBaseId, userId });
    },
    replies: [answer],
  }),
  'to-dos made on the way': () => ({
    agent: agentMode,
    replies: [
      activate('call_0', 'lobe-agent', 'builtin-calculator'),
      call('call_1', 'lobe-agent____createTodos', { adds: ['Think', 'Answer'] }),
      calculate('call_2'),
      answer,
    ],
  }),
};
