// Fixture: domain-specific wire frame parser not covered by stdlib or generic utilities.
export interface ToolDeltaFrame {
  callId: string;
  chunk: string;
  done: boolean;
}

export function parseToolDeltaLine(line: string): ToolDeltaFrame | null {
  if (!line.startsWith('tool:')) return null;
  const [, callId, flag, ...rest] = line.split(':');
  if (!callId || (flag !== '0' && flag !== '1')) return null;
  return {
    callId,
    chunk: rest.join(':'),
    done: flag === '1',
  };
}
