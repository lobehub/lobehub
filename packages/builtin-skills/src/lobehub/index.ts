import { type BuiltinSkill } from '@lobechat/types';

import { systemPrompt } from './content';
import { toResourceMeta } from './helpers';
import { LobeHubIdentifier, LobeHubManifest } from './manifest';
import agent from './references/agent';
import agentGroup from './references/agent-group';
import { artifact } from './references/artifact';
import automation from './references/automation';
import bot from './references/bot';
import botDiscord from './references/bot-discord';
import botFeishu from './references/bot-feishu';
import botLark from './references/bot-lark';
import botQQ from './references/bot-qq';
import botSlack from './references/bot-slack';
import botTelegram from './references/bot-telegram';
import botWechat from './references/bot-wechat';
import characterCard from './references/character-card';
import config from './references/config';
import connector from './references/connector';
import dashboard from './references/dashboard';
import device from './references/device';
import doc from './references/doc';
import emoji from './references/emoji';
import eval_ from './references/eval';
import file from './references/file';
import generate from './references/generate';
import goal from './references/goal';
import kb from './references/kb';
import memory from './references/memory';
import message from './references/message';
import model from './references/model';
import project from './references/project';
import provider from './references/provider';
import quota from './references/quota';
import search from './references/search';
import skill from './references/skill';
import task from './references/task.md';
import topic from './references/topic';
import trace from './references/trace';
import webhook from './references/webhook';
import work from './references/work';
import workspace from './references/workspace';

export { LobeHubIdentifier };

export const LobeHubSkill: BuiltinSkill = {
  ...LobeHubManifest,
  content: systemPrompt,
  resources: toResourceMeta({
    'references/agent-group.md': agentGroup,
    'references/agent.md': agent,
    'references/artifact.md': artifact,
    'references/automation.md': automation,
    'references/bot.md': bot,
    'references/bot/discord.md': botDiscord,
    'references/bot/feishu.md': botFeishu,
    'references/bot/lark.md': botLark,
    'references/bot/qq.md': botQQ,
    'references/bot/slack.md': botSlack,
    'references/bot/telegram.md': botTelegram,
    'references/bot/wechat.md': botWechat,
    'references/character-card.md': characterCard,
    'references/config.md': config,
    'references/connector.md': connector,
    'references/dashboard.md': dashboard,
    'references/device.md': device,
    'references/doc.md': doc,
    'references/emoji.md': emoji,
    'references/eval.md': eval_,
    'references/file.md': file,
    'references/generate.md': generate,
    'references/goal.md': goal,
    'references/kb.md': kb,
    'references/memory.md': memory,
    'references/message.md': message,
    'references/model.md': model,
    'references/project.md': project,
    'references/provider.md': provider,
    'references/quota.md': quota,
    'references/search.md': search,
    'references/skill.md': skill,
    'references/task.md': task,
    'references/topic.md': topic,
    'references/trace.md': trace,
    'references/webhook.md': webhook,
    'references/work.md': work,
    'references/workspace.md': workspace,
  }),
};
