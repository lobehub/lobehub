import { McpInputRequiredError } from '@lobechat/mcp-elicitation';
import type { CallToolRequestParams, Client, RequestOptions } from '@modelcontextprotocol/client';

import type { DeviceMcpGrant } from './types';

/** Bound to one isolated stdio session, never a pooled installation probe. */
export class DeviceRoots {
  private active = false;
  private consumed = false;
  constructor(
    private readonly client: Client,
    private readonly list: NonNullable<DeviceMcpGrant['roots']>,
  ) {
    client.registerCapabilities({ roots: {} });
    client.setRequestHandler('roots/list', () => this.answer());
  }

  private async answer() {
    if (!this.active || this.consumed) throw new Error('MCP root access denied');
    this.consumed = true;
    const roots = await this.list();
    if (!this.active) throw new Error('MCP root access denied');
    return { roots };
  }

  async invoke(params: CallToolRequestParams, options: RequestOptions) {
    this.active = true;
    try {
      try {
        return await this.client.callTool(params, options);
      } catch (error) {
        if (!(error instanceof McpInputRequiredError) || this.client.getProtocolEra() !== 'modern')
          throw error;
        const { requestState, inputRequests } = error.checkpoint.inputRequired;
        const entries = Object.entries(inputRequests ?? {});
        if (
          !requestState ||
          requestState.length > 16384 ||
          entries.length !== 1 ||
          entries[0][1].method !== 'roots/list' ||
          !/^[a-zA-Z0-9-]{1,128}$/.test(entries[0][0])
        )
          throw error;
        const inputResponses = { [entries[0][0]]: await this.answer() };
        options.signal?.throwIfAborted();
        const continuation = { ...params, requestState, inputResponses };
        return await this.client.callTool(continuation, options);
      }
    } finally {
      this.active = false;
    }
  }
}
