import type { ExternalAgentInvocation, ExternalAgentRegistration } from '@lobechat/types';

/**
 * Turning an external agent's invocation into one turn's command line, and reading what the turn
 * left behind. Pure — the device runners (`lh connect`, the desktop app) own the processes; this
 * keeps every external agent, preset or registered, on the same rules.
 */

export interface ExternalAgentTurn {
  /** The agent selected inside the external runtime; falls back to `defaultAgentId`. */
  agentId?: string;
  prompt: string;
  /** The session id the agent printed last turn, when its invocation captures one. */
  resumeId?: string;
  /** LobeHub's stable key for the conversation. */
  sessionId: string;
}

export interface ExternalAgentCommandLine {
  args: string[];
  /** Written to the process's stdin when no argument carries `{prompt}`. */
  stdin?: string;
}

const PLACEHOLDER = /\{(agentId|prompt|resumeId|sessionId)\}/g;

const mentionsPrompt = (args: readonly string[] | undefined) =>
  !!args?.some((arg) => arg.includes('{prompt}'));

export const buildExternalAgentCommandLine = (
  invocation: ExternalAgentInvocation,
  turn: ExternalAgentTurn,
): ExternalAgentCommandLine => {
  const values: Record<string, string> = {
    agentId: turn.agentId?.trim() || invocation.defaultAgentId || '',
    prompt: turn.prompt,
    resumeId: turn.resumeId ?? '',
    sessionId: turn.sessionId,
  };
  // One pass with a replacer function, so a prompt that itself contains `{sessionId}` or a `$&`
  // is inserted verbatim rather than expanded again.
  const fill = (arg: string) => arg.replaceAll(PLACEHOLDER, (_, key: string) => values[key]!);

  const resumes = !!turn.resumeId && !!invocation.resumeArgs?.length;
  const args = [...invocation.args.map(fill), ...(resumes ? invocation.resumeArgs!.map(fill) : [])];

  const promptInArgs =
    mentionsPrompt(invocation.args) || (resumes && mentionsPrompt(invocation.resumeArgs));
  return promptInArgs ? { args } : { args, stdin: turn.prompt };
};

const sessionPattern = (invocation: ExternalAgentInvocation) => {
  if (!invocation.session) return;
  try {
    return new RegExp(invocation.session.capture);
  } catch {
    return;
  }
};

/**
 * The session id a finished turn printed, for the next turn's `resumeArgs`. Read from the last
 * matching line: diagnostics may precede it, and an agent may rotate it mid-turn.
 */
export const captureExternalAgentSessionId = (
  invocation: ExternalAgentInvocation,
  output: { stderr: string; stdout: string },
): string | undefined => {
  const pattern = sessionPattern(invocation);
  if (!pattern) return;

  const lines = output[invocation.session!.from].split(/\r?\n/);
  for (const line of lines.reverse()) {
    const id = pattern.exec(line)?.[1];
    if (id) return id;
  }
};

/**
 * What a `stdout` agent answered: its output, minus the session line when the session id is
 * printed to stdout too.
 */
export const readExternalAgentReply = (
  invocation: ExternalAgentInvocation,
  stdout: string,
): string => {
  const pattern = invocation.session?.from === 'stdout' ? sessionPattern(invocation) : undefined;
  const text = pattern
    ? stdout
        .split(/\r?\n/)
        .filter((line) => !pattern.test(line))
        .join('\n')
    : stdout;
  return text.trim();
};

/** The invocation a device registry entry describes. */
export const invocationFromRegistration = (
  registration: ExternalAgentRegistration,
): ExternalAgentInvocation => ({
  args: registration.args,
  reply: registration.reply,
  ...(registration.resumeArgs && { resumeArgs: registration.resumeArgs }),
  ...(registration.session && { session: registration.session }),
});
