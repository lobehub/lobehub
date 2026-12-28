import { DEFAULT_SYSTEM_AGENT_CONFIG } from '@/const/settings';
import { type UserStore } from '@/store/user';
import { type SystemAgentItem } from '@/types/user/settings';
import { merge } from '@/utils/merge';

import { currentSettings } from './settings';

const currentSystemAgent = (s: UserStore) =>
  merge(DEFAULT_SYSTEM_AGENT_CONFIG, currentSettings(s).systemAgent);

const translation = (s: UserStore) => currentSystemAgent(s).translation;
const asr = (s: UserStore) => currentSystemAgent(s).asr;
const isAsrConfigured = (s: UserStore) => {
  const { model, provider } = asr(s);

  return !!model && !!provider;
};
const topic = (s: UserStore) => currentSystemAgent(s).topic;
const topicAutoSummary = (s: UserStore) => currentSystemAgent(s).topicAutoSummary;
const thread = (s: UserStore) => currentSystemAgent(s).thread;
const agentMeta = (s: UserStore) => currentSystemAgent(s).agentMeta;
const promptRewrite = (s: UserStore) => currentSystemAgent(s).promptRewrite;
const generationTopic = (s: UserStore) => currentSystemAgent(s).generationTopic;
const inputCompletion = (s: UserStore) => currentSystemAgent(s).inputCompletion;
/**
 * Following the Flash tier is only written into a slot when the Service Model
 * settings are saved, so a tier saved before this slot existed is read here.
 */
const nextMessageSuggestion = (s: UserStore): SystemAgentItem => {
  const item = currentSystemAgent(s).nextMessageSuggestion;
  const stored = s.settings.systemAgent;
  const flash = stored?.tiers?.flash;
  if (stored?.nextMessageSuggestion?.model || !flash?.model || !flash.provider) return item;

  return { ...item, model: flash.model, provider: flash.provider };
};
const followUpAction = (s: UserStore) => currentSystemAgent(s).followUpAction;
const goal = (s: UserStore) => currentSystemAgent(s).goal;
const expertise = (s: UserStore) => currentSystemAgent(s).expertise;

export const systemAgentSelectors = {
  agentMeta,
  asr,
  expertise,
  followUpAction,
  generationTopic,
  goal,
  inputCompletion,
  isAsrConfigured,
  nextMessageSuggestion,
  promptRewrite,
  thread,
  topic,
  topicAutoSummary,
  translation,
};
