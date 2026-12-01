import { parseMcpStatusResponse } from '../adapters/claudeCode/mcpStartupWait';

/** Rewrite one stream-json line if it answers `mcp_status`, keeping only the shareable fields. */
const redactMcpStatusLine = (line: string): string => {
  if (!line.includes('"mcpServers"')) return line;
  try {
    const message = JSON.parse(line);
    const inner = message?.response?.response;
    if (message?.type !== 'control_response' || !Array.isArray(inner?.mcpServers)) return line;
    const servers = parseMcpStatusResponse(message.response) ?? [];
    return JSON.stringify({
      ...message,
      response: { ...message.response, response: { ...inner, mcpServers: servers } },
    });
  } catch {
    return line;
  }
};

/**
 * Wrap a raw stdout tee (`--raw-dump`) so the `mcp_status` answers the wait
 * asks for reach it without each server's `config`, whose headers and env
 * carry the user's API keys. Every other line passes through unchanged; lines
 * are re-framed on `\n`, so a chunk boundary inside a line delays that line
 * until its end arrives.
 */
export const createMcpStatusRedactingTee = (
  write: (chunk: Buffer) => void,
): ((chunk: Buffer) => void) => {
  let partial = '';
  return (chunk) => {
    const text = partial + chunk.toString('utf8');
    const end = text.lastIndexOf('\n');
    if (end === -1) {
      partial = text;
      return;
    }
    partial = text.slice(end + 1);
    const lines = text.slice(0, end).split('\n').map(redactMcpStatusLine);
    write(Buffer.from(`${lines.join('\n')}\n`, 'utf8'));
  };
};
