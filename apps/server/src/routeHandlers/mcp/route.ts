import { mcpApp } from '@lobechat/openapi';

/** LobeHub as an MCP server: `packages/openapi/src/mcp`. */
const handler = (request: Request) => mcpApp.fetch(request);

export const GET = handler;
export const POST = handler;
export const DELETE = handler;
export const OPTIONS = handler;
