import { Client as McpClient } from '@modelcontextprotocol/client';
import { Client as WorkflowClient } from '@upstash/workflow';

import { SessionPool } from './sessionPool';

export const createClients = (token: string) => ({
  mcp: new McpClient({ name: 'lobehub', version: '1.0.0' }),
  sessions: new SessionPool({ max: 4 }),
  workflow: new WorkflowClient({ token }),
});
