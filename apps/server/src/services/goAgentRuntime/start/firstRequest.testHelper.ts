import { expect, vi } from 'vitest';

import * as setting from '@/business/server/agent-run/agentRuntimeFirstRequest';
import * as sourceCheck from '@/business/server/agent-run/agentRuntimeSourceCheck';
import { turnLog, type TurnLogFields } from '@/server/utils/goAgentRuntimeLog';

import * as internalCalls from '../host/internalCalls';

/** Who builds the first model request of a turn, and judges what each request may still hold. */
export type Builder = 'engine' | 'host';

const sourceQuestions = new Set([
  'check_context_sources',
  'find_deleted_sources',
  'find_held_documents',
  'find_unused_document_sources',
]);

/**
 * Lets `builder` build the first requests and judge the sources until `end`, which returns what was
 * logged for each turn that was handed over, such as who really did.
 */
export const letBuild = (builder: Builder) => {
  const handedOver: TurnLogFields[] = [];
  const asked: string[] = [];
  const { info } = turnLog;
  const { answerUnkept } = internalCalls;
  const spies = [
    vi.spyOn(setting, 'isFirstRequestLeftToAgentRuntime').mockResolvedValue(builder === 'engine'),
    vi.spyOn(sourceCheck, 'agentRuntimeSourceCheck').mockResolvedValue(builder),
    vi.spyOn(internalCalls, 'answerUnkept').mockImplementation((services, call) => {
      if (sourceQuestions.has(call.request.apiName)) asked.push(call.request.apiName);
      return answerUnkept(services, call);
    }),
    vi.spyOn(turnLog, 'info').mockImplementation((message, fields) => {
      if (message === 'A turn was handed over') handedOver.push(fields!);
      info(message, fields);
    }),
  ];
  return {
    end: () => {
      for (const spy of spies) spy.mockRestore();
      const judges = handedOver.map(({ sourceCheckBy }) => sourceCheckBy);
      expect(new Set(judges)).toEqual(new Set(judges.length > 0 ? [builder] : []));
      // An engine that judges asks this server nothing about it. One of an earlier version may.
      if (builder === 'engine' && !process.env.AGENT_RUNTIME_INTEROP_GO) expect(asked).toEqual([]);
      return handedOver;
    },
  };
};
