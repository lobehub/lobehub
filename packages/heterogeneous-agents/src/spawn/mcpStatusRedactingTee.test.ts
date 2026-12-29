import { describe, expect, it } from 'vitest';

import { createMcpStatusRedactingTee } from './mcpStatusRedactingTee';

describe('createMcpStatusRedactingTee', () => {
  it('drops server configs from mcp_status answers and passes other lines through', () => {
    const out: string[] = [];
    const tee = createMcpStatusRedactingTee((chunk) => out.push(chunk.toString()));
    const answer = JSON.stringify({
      response: {
        request_id: 'r1',
        response: {
          mcpServers: [
            { config: { headers: { 'x-api-key': 'secret' } }, name: 'exa', status: 'pending' },
          ],
        },
        subtype: 'success',
      },
      type: 'control_response',
    });
    const other = JSON.stringify({ subtype: 'init', type: 'system' });

    // Split mid-line: the answer is written once its end arrives.
    tee(Buffer.from(answer.slice(0, 40)));
    tee(Buffer.from(`${answer.slice(40)}\n${other}\n`));

    const dump = out.join('');
    expect(dump).not.toContain('secret');
    expect(JSON.parse(dump.split('\n')[0]).response.response.mcpServers).toEqual([
      { name: 'exa', status: 'pending' },
    ]);
    expect(dump.split('\n')[1]).toBe(other);
  });
});
