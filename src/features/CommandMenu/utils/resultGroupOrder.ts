import { type ValidSearchType } from './queryParser';

export const RESULT_GROUP_ORDER_GLOBAL = [
  'task',
  'goal',
  'message',
  'agent',
  'chatGroup',
  'topic',
  'page',
  'memory',
  'file',
  'folder',
  'knowledgeBase',
  'mcp',
  'plugin',
  'communityAgent',
] as const satisfies readonly ValidSearchType[];

export const RESULT_GROUP_ORDER_AGENT_SCOPED = [
  'topic',
  'message',
  'task',
  'goal',
  'agent',
  'chatGroup',
  'page',
  'memory',
  'file',
  'folder',
  'knowledgeBase',
  'mcp',
  'plugin',
  'communityAgent',
] as const satisfies readonly ValidSearchType[];

export const getResultGroupOrder = (isAgentScoped: boolean): readonly ValidSearchType[] =>
  isAgentScoped ? RESULT_GROUP_ORDER_AGENT_SCOPED : RESULT_GROUP_ORDER_GLOBAL;
