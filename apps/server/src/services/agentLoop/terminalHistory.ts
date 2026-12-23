export function policyNotice(reason: string) {
  if (reason === 'tool_call_repeat_limit')
    return 'Stopped because repeated tool calls made no progress.';
  if (reason === 'tool_name_unresolved')
    return 'Stopped after 3 consecutive replies called tools that do not exist.';
  if (reason === 'max_steps') return 'Stopped at the step limit for this run.';
  if (reason === 'deadline') return 'Stopped at the time limit for this run.';
}
