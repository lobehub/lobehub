export {
  appendExecutionEnvironment,
  deviceFileDelivery,
  deviceSystemPrompt,
  extractExecutionEnvironment,
  getShellSystemPrompt,
  // The desktop manifest only offers a local execScript, in page scope too.
  deviceSystemPrompt as pageSystemPrompt,
  sharedSkillGuidelines,
  deviceSystemPrompt as systemPrompt,
} from './systemRole';
