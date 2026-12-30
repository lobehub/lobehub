import { type ValidSearchType } from './queryParser';

const defineResultGroupOrder = <const T extends readonly ValidSearchType[]>(
  order: Exclude<ValidSearchType, T[number]> extends never ? T : never,
): T => order;

export const RESULT_GROUP_ORDER_GLOBAL = defineResultGroupOrder([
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
]);

export const RESULT_GROUP_ORDER_AGENT_SCOPED = defineResultGroupOrder([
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
]);

export const getResultGroupOrder = (isAgentScoped: boolean): readonly ValidSearchType[] =>
  isAgentScoped ? RESULT_GROUP_ORDER_AGENT_SCOPED : RESULT_GROUP_ORDER_GLOBAL;
