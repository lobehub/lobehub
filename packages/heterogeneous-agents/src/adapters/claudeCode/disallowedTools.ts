/**
 * Claude Code built-in tools disabled in every LobeHub run, whether spawned
 * through the CLI (`--disallowedTools`) or the Agent SDK (`disallowedTools`).
 *
 * - `AskUserQuestion`: CC's CLI self-injects an `is_error: "Answer questions?"`
 *   tool_result in `-p` mode before the host can surface the questions, so the
 *   model falls back to plain-text prompting anyway.
 * - `Monitor` / `ScheduleWakeup`: can hit the same stuck wakeup path in both
 *   desktop and sandbox runs.
 * - `CronCreate`: its jobs live only in the CC session and fire only while that
 *   session stays idle and open. A LobeHub run exits after its reply, so the
 *   job never fires, yet the model tells the user it scheduled one.
 * - `CronDelete` / `CronList`: only manage `CronCreate` jobs, so they have
 *   nothing to act on.
 * - `RemoteTrigger`: schedules runs in Claude's own cloud, whose results never
 *   come back to the LobeHub conversation.
 * - `PushNotification`: notifies the terminal or Claude's own mobile app, not
 *   LobeHub's notifications.
 * - `ReportFindings`: hands review findings to the host UI and tells the model
 *   not to repeat them as text. LobeHub has no dedicated card for it, so the
 *   findings can go unseen.
 * - `SavePlugin`: uploads a plugin to the user's claude.ai account.
 * - `ListAgents`: lists other Claude sessions on the machine and account, which
 *   the model can mistake for LobeHub agents. `SendMessage` stays enabled
 *   because resuming a finished subagent needs it.
 */
export const CLAUDE_CODE_DISALLOWED_TOOLS = [
  'AskUserQuestion',
  'Monitor',
  'ScheduleWakeup',
  'CronCreate',
  'CronDelete',
  'CronList',
  'RemoteTrigger',
  'PushNotification',
  'ReportFindings',
  'SavePlugin',
  'ListAgents',
] as const;
