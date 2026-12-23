/** What the model and the user read when a call ends without a result. */
export const notices = {
  cancelled: 'The run ended before this tool was executed.',
  changed:
    "The tool's definition, target or permission changed before this call ran, so it was not executed. Call the tool again if it is still available and needed.",
  expired: 'The request was not answered in time and has expired. The tool was not executed.',
  replaced:
    'This request belongs to an answer that has since been replaced, so it was not executed.',
  unknown:
    'No result was received before the time limit or the end of the run. The tool may still have taken effect. Check the current state before calling it again.',
} as const;
