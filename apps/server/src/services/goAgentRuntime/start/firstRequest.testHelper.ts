import { vi } from 'vitest';

import * as setting from '@/business/server/agent-run/agentRuntimeFirstRequest';
import { turnLog, type TurnLogFields } from '@/server/utils/goAgentRuntimeLog';

/** Who builds the first model request of a turn. */
export type Builder = 'engine' | 'host';

/**
 * Lets `builder` build the first requests until `end`, which returns what was logged for each turn
 * that was handed over, such as who really did.
 */
export const letBuild = (builder: Builder) => {
  const handedOver: TurnLogFields[] = [];
  const { info } = turnLog;
  const spies = [
    vi.spyOn(setting, 'isFirstRequestLeftToAgentRuntime').mockResolvedValue(builder === 'engine'),
    vi.spyOn(turnLog, 'info').mockImplementation((message, fields) => {
      if (message === 'A turn was handed over') handedOver.push(fields!);
      info(message, fields);
    }),
  ];
  return {
    end: () => {
      for (const spy of spies) spy.mockRestore();
      return handedOver;
    },
  };
};
