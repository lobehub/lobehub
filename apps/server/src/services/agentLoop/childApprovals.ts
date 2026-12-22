import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import { version } from './sources';

export function lockChildApprovals(tools: ToolDefinition[]) {
  for (const tool of tools) {
    if (tool.approvalRequired && !tool.waitInTurn) {
      tool.waitInTurn = true;
      tool.version = version([tool.version, 'child-wait']);
    }
  }
}
