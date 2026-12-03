import type { HeterogeneousAgentType } from '@lobechat/heterogeneous-agents';

/** Hide a prompt passed on argv from logs and traces. */
export const redactPromptArgs = (args: string[], agentType: HeterogeneousAgentType): string[] => {
  let redactNext = false;
  const supportsShortPromptFlag = agentType === 'kimi-code';

  return args.map((arg) => {
    if (redactNext) {
      redactNext = false;
      return '[REDACTED]';
    }

    if (arg === '--prompt' || (supportsShortPromptFlag && arg === '-p')) {
      redactNext = true;
      return arg;
    }

    // Codex's appended system prompt (the agent's core instruction) rides on argv.
    if (arg.startsWith('developer_instructions=')) return 'developer_instructions=[REDACTED]';
    if (arg.startsWith('--config=developer_instructions=')) {
      return '--config=developer_instructions=[REDACTED]';
    }
    if (arg.startsWith('--prompt=')) return '--prompt=[REDACTED]';
    if (supportsShortPromptFlag && arg.startsWith('-p=')) return '-p=[REDACTED]';

    return arg;
  });
};
