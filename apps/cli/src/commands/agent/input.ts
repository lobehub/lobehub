import { loopToolAnswerSchema } from '@lobechat/types';
import type { Command } from 'commander';

import { readOrAnswerToolInput } from '../../api/agentLoop';
import { resolveWorkspaceRef } from '../../api/workspaceRef';
import { log } from '../../utils/logger';

export async function parseToolAnswer(stream: NodeJS.ReadableStream) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const value of stream) {
    const bytes = Buffer.from(value);
    size += bytes.length;
    if (size > 256 * 1024) throw new Error('Input exceeds 256 KiB.');
    chunks.push(bytes);
  }
  try {
    return loopToolAnswerSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    throw new Error(
      'Expected JSON with commandId, version, round and a responses object keyed by request ID.',
    );
  }
}

export function registerAgentInputCommand(agent: Command) {
  agent
    .command('input <actionId>')
    .description('Read a pending MCP input as JSON or submit a private answer from stdin')
    .option('--answer', 'Submit JSON on stdin. Reuse commandId when retrying a lost response.')
    .option('--workspace <workspace>', 'Workspace containing the action')
    .action(async (actionId: string, options: { answer?: boolean; workspace?: string }) => {
      try {
        if (options.answer && process.stdin.isTTY)
          throw new Error('Pipe the answer as JSON on stdin.');
        const body = options.answer ? await parseToolAnswer(process.stdin) : undefined;
        const workspaceId = await resolveWorkspaceRef(options.workspace);
        const result = await readOrAnswerToolInput(actionId, workspaceId, body);
        process.stdout.write(JSON.stringify(result) + '\n');
      } catch (error) {
        log.error(error instanceof Error ? error.message : 'Cannot process MCP input.');
        process.exitCode = 1;
      }
    });
}
