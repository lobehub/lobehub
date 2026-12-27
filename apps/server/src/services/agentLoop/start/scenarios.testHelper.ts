import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';

import { AgentDocumentModel, PolicyLoad } from '@/database/models/agentDocuments';
import { CompressionRepository } from '@/database/repositories/compression';
import {
  agentOperations,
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
  userSettings,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { AiAgentService } from '@/server/services/aiAgent';
import { queueFollowUp } from '@/server/services/aiAgent/steerQueue/followUps';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { redisService } from '@/server/services/redis';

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
  /**
   * Set when requests show something that can change without a call. It is late
   * when a result brings the first placeholder: the engine finds it in a request
   * it built already, and asks a second time.
   */
  showing?: boolean | 'late';
  /** How many summaries of the history the turns make. */
  summaries?: number;
}

const call = (id: string, name: string, args: unknown): Reply => ({ calls: [{ args, id, name }] });
export const activate = (id: string, ...identifiers: string[]) =>
  call(id, 'lobe-activator____activateTools', { identifiers });
export const calculate = (id: string): Reply => ({
  ...call(id, 'builtin-calculator____calculate', { expression: '6 * 7' }),
  text: 'Let me calculate.',
});
export const answer = { text: 'It is 42.' };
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
export const earlier = (place: Place) => {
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
export const addFile = async (
  { db, id, userId, vendor }: Place,
  name: string,
  content?: string,
) => {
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

/** A document that the prompt only names. The list begins with the latest one. */
const write = ({ agentId, db, userId }: Place, name: string, minutes = 0) =>
  new AgentDocumentModel(db, userId).create(agentId, name, 'Notes', {
    createdAt: now,
    policyLoad: PolicyLoad.PROGRESSIVE,
    updatedAt: new Date(now.getTime() + minutes * 60_000),
  });

const rename = ({ db, topicId }: Place, title: string) =>
  db.update(topics).set({ title }).where(eq(topics.id, topicId));

const speak = async ({ db, userId }: Place, responseLanguage: string) => {
  const general = { responseLanguage };
  await db
    .insert(userSettings)
    .values({ general, id: userId })
    .onConflictDoUpdate({ set: { general }, target: userSettings.id });
};

/** Another topic, which a message of this one refers to. */
const say = async ({ agentId, db, id, userId }: Place, content: string, minutes = 0) => {
  const topicId = id('tpc_numbers');
  const time = new Date(now.getTime() + minutes * 60_000);
  await db
    .insert(topics)
    .values({ ...dates, agentId, id: topicId, title: 'Numbers', userId })
    .onConflictDoNothing();
  await db.insert(messages).values({
    agentId,
    content,
    createdAt: time,
    id: id(`msg_numbers_${minutes}`),
    role: 'user',
    topicId,
    updatedAt: time,
    userId,
  });
  return `See <refer_topic name="Numbers" id="${topicId}" />. How much is 6 times 7?`;
};

/** More than a request may have before older messages are summarized. */
export const tooLong = { text: 'far away '.repeat(50_000), tokens: 100_000 };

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
    showing: 'late',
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
  (...members: { agent?: Partial<typeof agents.$inferInsert>; replies: Reply[]; role: string }[]) =>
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
        for (const [index, { agent, role }] of members.entries()) {
          await db.insert(agents).values({
            ...agent,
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
      // Everyone sees the list of agents.
      showing: true,
    };
  };

/** Agent mode, with no more of the history than this. */
const limited = (historyCount: number) => ({
  chatConfig: { ...agentMode.chatConfig, enableHistoryCount: true, historyCount },
});
const calculateTwice = (id: string): Reply => ({
  calls: ['6 * 7', '7 * 6'].map((expression, index) => ({
    args: { expression },
    id: `${id}_${index}`,
    name: 'builtin-calculator____calculate',
  })),
});
/** The run is told what to do with a message that is not stored. */
const instructed = (place: Place, historyCount: number, replies: Reply[]): Scenario => ({
  agent: limited(historyCount),
  prepare: () => earlier(place),
  replies,
  send: {
    ephemeralUserMessage: 'Compute it step by step.',
    parentMessageId: place.id('msg_6'),
    prompt: 'Compute it step by step.',
    suppressUserMessage: true,
  },
});
const byOneTool = [
  activate('call_0', 'builtin-calculator'),
  calculate('call_1'),
  calculate('call_2'),
  answer,
];
const byTwoTools = [
  activate('call_0', 'builtin-calculator'),
  calculateTwice('call_1'),
  calculate('call_2'),
  answer,
];
/** Names no tool has: alone, beside a tool that exists, and one that only leaves out its tool. */
const byWrongNames: Reply[] = [
  call('call_0', 'computeTheAnswer', { expression: '6 * 7' }),
  activate('call_1', 'builtin-calculator'),
  {
    calls: [
      { args: { expression: '6 * 7' }, id: 'call_2', name: 'calculator.calculate' },
      { args: { expression: '6 * 7' }, id: 'call_3', name: 'builtin-calculator____calculate' },
    ],
  },
  call('call_4', 'calculate', { expression: '6 * 7' }),
  answer,
];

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
          await write(place, 'second.md', 1);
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
  // The app made that worktree for one earlier topic, so a new run starts in the source.
  'a device whose saved directory still names the worktree of another topic': (place) => ({
    agent: {
      ...agentMode,
      agencyConfig: {
        boundDeviceId: place.id('device'),
        executionTarget: 'device',
        workingDirByDevice: {
          [place.id('device')]: {
            git: { activeWorktree: '/worktrees/old', autoCreated: true, branch: 'old' },
            path: '/work/source',
            repoType: 'git',
            sessionPath: '/worktrees/old',
          },
        },
      },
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
  'a group and a member that takes less than its history': speakingMembers({
    agent: limited(5),
    replies: byOneTool,
    role: 'You are good with numbers.',
  }),
  'a group and a member that uses two tools at once': speakingMembers({
    agent: limited(5),
    replies: byTwoTools,
    role: 'You are good with numbers.',
  }),
  'an instruction that is not stored': (place) => instructed(place, 8, byOneTool),
  'an instruction that is not stored, until the history leaves it out': (place) =>
    instructed(place, 2, byOneTool),
  'an instruction that is not stored, until a step uses two tools': (place) =>
    instructed(place, 5, byTwoTools),
  'an instruction that is not stored, and names no tool has': (place) =>
    instructed(place, 20, byWrongNames),
  'names no tool has': () => ({ agent: agentMode, replies: byWrongNames }),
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
  'a sandbox that gets files after an instruction that is not stored': (place) => ({
    ...instructed(place, 8, [
      { ...calculate('call_0'), meanwhile: () => upload(place, 'second.png') },
      { ...calculateTwice('call_1'), meanwhile: () => upload(place, 'third.png') },
      answer,
    ]),
    agent: sandboxed,
    prepare: async () => {
      await earlier(place);
      await upload(place, 'first.png');
    },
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
  'a reference of a skill that the model reads': () => ({
    agent: { ...agentMode, plugins: ['lobehub'] },
    replies: [
      call('call_0', 'builtin-skills____activateSkill', { name: 'lobehub' }),
      call('call_1', 'builtin-skills____readReference', {
        id: 'lobehub',
        path: 'references/device',
      }),
      answer,
    ],
    showing: 'late',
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
  // Only the numbers in the error differ. The run ends with the call after the 20th.
  'a tool that keeps failing the same way': () => ({
    agent: agentMode,
    replies: [
      activate('call_0', 'builtin-calculator'),
      ...Array.from({ length: 21 }, (_, index) =>
        call(`call_${index + 1}`, 'builtin-calculator____calculate', {
          expression: `${index} * (`,
        }),
      ),
    ],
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
    showing: true,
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
    showing: true,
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
          await write(place, 'second.md', 1);
          await addSkill(place);
        },
      },
      { ...calculate('call_0'), ...tooLong, meanwhile: () => write(place, 'third.md', 2) },
      { text: 'They calculated.' },
      calculate('call_1'),
      answer,
    ],
    summaries: 1,
  }),
  // The engine refuses the calls of these itself, so the server never hears of
  // them. What changed meanwhile is told to the model all the same.
  'a title that changes, in the instructions of the agent': (place) => ({
    agent: { ...agentMode, systemRole: 'You help with {{topic_title}}, {{username}}.' },
    replies: [{ ...calculate('call_0'), meanwhile: () => rename(place, 'Products') }, answer],
    showing: true,
  }),
  'a title that changes, in a skill the model activated': (place) => ({
    agent: { ...agentMode, plugins: ['lobehub'] },
    replies: [
      {
        ...call('call_0', 'builtin-skills____activateSkill', { name: 'lobehub' }),
        meanwhile: () => rename(place, 'Products'),
      },
      { ...calculate('call_1'), meanwhile: () => rename(place, 'Numbers') },
      answer,
    ],
    showing: 'late',
  }),
  'a title that changes, which the model does not see': (place) => ({
    agent: agentMode,
    replies: [{ ...calculate('call_0'), meanwhile: () => rename(place, 'Products') }, answer],
  }),
  'a language that changes': (place) => ({
    agent: { ...agentMode, systemRole: 'Answer in {{language}}, {{locale}}.' },
    prepare: () => speak(place, 'de-DE'),
    replies: [{ ...calculate('call_0'), meanwhile: () => speak(place, 'fr-FR') }, answer],
    showing: true,
  }),
  'a language that changes, which only the settings of the request tell': (place) => ({
    agent: agentMode,
    prepare: () => speak(place, 'de-DE'),
    replies: [{ ...calculate('call_0'), meanwhile: () => speak(place, 'fr-FR') }, answer],
    showing: true,
  }),
  'a context that the caller of the run replaces': ({ db, topicId }) => {
    const page = (text: string) => ({
      content: { text, type: 'text' as const },
      placement: 'virtual_tail' as const,
      wrapper: { tag: 'page' },
    });
    return {
      agent: agentMode,
      replies: [
        {
          ...calculate('call_0'),
          meanwhile: async () => {
            const [{ id }] = await db
              .select({ id: agentOperations.id })
              .from(agentOperations)
              .where(eq(agentOperations.topicId, topicId));
            await redisService.agentRunContext.set(id, [page('The page shows 6 x 8.')]);
          },
        },
        answer,
      ],
      send: { additionalContexts: [page('The page shows 6 x 7.')], trigger: RequestTrigger.Api },
      showing: true,
    };
  },
  'a topic referred to that goes on': (place) => ({
    agent: agentMode,
    prepare: async () => ({ prompt: await say(place, 'I like 6.') }),
    replies: [
      {
        ...calculate('call_0'),
        meanwhile: () => say(place, 'And 7.', 1).then(() => {}),
      },
      answer,
    ],
    showing: true,
  }),
  'a summarized topic referred to that goes on': (place) => ({
    agent: agentMode,
    prepare: async () => {
      const prompt = await say(place, 'I like 6.');
      const { db, id } = place;
      const autoSummary = { summarizedAt: new Date(now.getTime() + 30_000).toISOString() };
      await db
        .update(topics)
        .set({ historySummary: 'They like 6.', metadata: { autoSummary } as never })
        .where(eq(topics.id, id('tpc_numbers')));
      await say(place, 'And 7.', 1);
      return { prompt };
    },
    replies: [
      { ...calculate('call_0'), meanwhile: () => say(place, 'And 8.', 2).then(() => {}) },
      answer,
    ],
    showing: true,
  }),
  'a topic that a later message refers to': (place) => ({
    agent: agentMode,
    replies: [
      {
        ...calculate('call_0'),
        meanwhile: async () => interrupt(place, await say(place, 'I like 6.')),
      },
      answer,
    ],
    showing: true,
  }),
  'a document in the prompt that changes': (place) => {
    const { agentId, db, userId } = place;
    const model = new AgentDocumentModel(db, userId);
    let id: string;
    return {
      agent: agentMode,
      prepare: async () => {
        const policyLoad = PolicyLoad.ALWAYS;
        ({ id } = await model.create(agentId, 'rules.md', 'Be brief.', { ...dates, policyLoad }));
      },
      replies: [
        {
          ...calculate('call_0'),
          meanwhile: () => model.update(id, { content: 'Be exact.' }).then(() => {}),
        },
        answer,
      ],
      showing: true,
    };
  },
  // It is long, so the prompt has as much of it as the model asked for.
  'a document the model has loaded into the prompt': (place) => {
    const load = { id: '', rule: { maxTokens: 21, mode: 'always' } };
    return {
      agent: agentMode,
      prepare: async () => {
        const text = 'Six is a number. 六是一个数字，七也是。\n\n'.repeat(5);
        ({ id: load.id } = await new AgentDocumentModel(place.db, place.userId).create(
          place.agentId,
          'notes.md',
          text,
          { ...dates, policyLoad: PolicyLoad.PROGRESSIVE },
        ));
        return { prompt: `Always load ${load.id}.` };
      },
      replies: [
        activate('call_0', 'lobe-agent-documents', 'builtin-calculator'),
        call('call_1', 'lobe-agent-documents____updateLoadRule', load),
        calculate('call_2'),
        answer,
      ],
      showing: true,
    };
  },
  'private documents and files, and a bot in a group': (place) => {
    const { agentId, db, userId } = place;
    const model = new AgentDocumentModel(db, userId);
    const ids: Record<string, string> = {};
    const show = (name: string, audience: 'all' | 'private') =>
      model.updateToolLoadRule(ids[name], { audience });
    return {
      agent: agentMode,
      prepare: async () => {
        for (const name of ['six', 'seven', 'eight']) {
          const fileId = await addFile(place, `${name}.txt`, `The secret of ${name}.`);
          await db.insert(agentsFiles).values({ ...dates, agentId, enabled: true, fileId, userId });
          const documentId = place.id(`docs_${name}`);
          ({ id: ids[name] } = await model.associate({ agentId, documentId }));
        }
        for (const name of ['rules', 'salary'])
          ({ id: ids[name] } = await model.create(agentId, `${name}.md`, `All about ${name}.`, {
            ...dates,
            policyLoad: PolicyLoad.ALWAYS,
          }));
        await show('six', 'private');
        await show('salary', 'private');
      },
      replies: [
        {
          ...calculate('call_0'),
          meanwhile: async () => {
            await show('six', 'all');
            await show('seven', 'private');
            await show('rules', 'private');
          },
        },
        answer,
      ],
      send: {
        botContext: {
          applicationId: 'app',
          isDirectMessage: false,
          isOwner: true,
          platform: 'telegram',
          platformThreadId: 'telegram:1',
          senderExternalUserId: 'owner',
        } as never,
        botPlatformContext: { platformName: 'Telegram', supportsMarkdown: false } as never,
        interactiveStart: false,
        trigger: RequestTrigger.Bot,
      },
      showing: true,
    };
  },
  'a document that is gone after the model read it': (place) => {
    const { db, userId } = place;
    const model = new AgentDocumentModel(db, userId);
    let id: string;
    return {
      agent: agentMode,
      prepare: async () => {
        ({ id } = await write(place, 'notes.md'));
        const tool = {
          apiName: 'readDocument',
          arguments: JSON.stringify({ id }),
          id: 'call_old',
          identifier: 'lobe-agent-documents',
        };
        await past(place, [
          { content: 'What do the notes say?', role: 'user' },
          { content: '', role: 'assistant', tool },
          { content: 'Notes', role: 'tool', state: { id }, tool },
          { content: 'Notes.', role: 'assistant' },
        ]);
      },
      replies: [
        { ...calculate('call_0'), meanwhile: () => model.delete(id).then(() => {}) },
        answer,
      ],
      showing: true,
    };
  },
  'another agent that is added when the model may manage them': (place) => ({
    agent: agentMode,
    replies: [
      activate('call_0', 'lobe-agent-management'),
      { ...calculate('call_1'), meanwhile: () => addHelper(place).then(() => {}) },
      answer,
    ],
    showing: true,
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
