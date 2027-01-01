export default {
  'description':
    "These features are experimental. We might remove them, and they might have bugs. We'd love your feedback while using them.",
  'features.agentGraphConfig.desc':
    'Show graph runtime configuration in an agent profile advanced settings.',
  'features.agentGraphConfig.title': 'Agent graph runtime configuration',
  'features.agentSelfIteration.desc':
    'Allow the agent to reflect, build self-awareness, and continuously iterate through ongoing attempts and interactions.',
  'features.agentSelfIteration.title': 'Agent self-iteration',
  'features.assistantMessageGroup.desc':
    'Group agent messages and their tool call results together for display',
  'features.assistantMessageGroup.title': 'Agent message grouping',
  'features.claudeCodeSdk.desc':
    'Run Claude Code sessions through the Claude Agent SDK instead of spawning the CLI. Enables richer streaming and session control.',
  'features.claudeCodeSdk.title': 'Claude Code SDK runtime',
  'features.codexAppServer.desc':
    'Run Codex through App Server on desktop or a connected device for interactive questions and native turn control. Applies to subsequent runs.',
  'features.codexAppServer.title': 'Codex App Server runtime',
  'features.contextUsage.desc':
    'Always show context usage at the bottom right of the chat input, and enable the /context panel in topics that use the new agent engine. When off, usage appears only above 50%.',
  'features.contextUsage.title': 'Show context usage',
  'features.desktopSplitView.desc':
    'Show two desktop tabs side by side, with independent navigation and a resizable divider.',
  'features.desktopSplitView.title': 'Split tab view',
  'features.deviceStreaming.desc':
    "View and control another of your computers from here: its desktop, or a Mac's iOS Simulator beside the conversation. That computer needs LobeHub Desktop signed in to the same account.",
  'features.deviceStreaming.title': 'Remote view',
  'features.goApi.desc':
    'Load the activity heatmap and the model ranking on the Statistics page from the new API service, written in Go. The numbers stay the same. If they fail to load, turn this off.',
  'features.goApi.title': 'New API service',
  'features.harnessSettings.desc':
    'Show the engine settings of agents and topics. Hiding them changes nothing for agents and topics that already use the new engine.',
  'features.harnessSettings.title': 'New agent engine',
  'features.imessage.desc':
    'Connect agents to iMessage through the local LobeHub Desktop BlueBubbles bridge.',
  'features.imessage.title': 'iMessage channel',
  'features.inAppBrowser.desc':
    'Show the Browser tab in the conversation side panel: an embedded browser that opens search results in place and lets agents browse visibly.',
  'features.inAppBrowser.title': 'In-app browser',
  'features.groupChat.desc': 'Enable multi-agent group chat coordination.',
  'features.groupChat.title': 'Group chat (multi-agent)',
  'features.pageCollab.desc':
    "Edit workspace pages together in real time and see who else is on the page. When off, pages still save normally and show teammates' changes after a refresh.",
  'features.pageCollab.title': 'Live page collaboration',
  'features.taskVerify.desc':
    'Add an Acceptance section to the task detail: describe acceptance in one sentence and let AI generate editable verify criteria.',
  'features.taskVerify.title': 'Acceptance',
  'features.selfLearning.desc':
    'Agents learn from your conversations in the background and review their day each night. See the results under Memory → Self-evolving.',
  'features.selfLearning.note':
    'This runs model calls in the background and uses additional quota. Each nightly review covers up to 50 conversations.',
  'features.selfLearning.title': 'Self-evolving',
  'features.topicBugReport.desc':
    'Adds Report bug to the topic menu. Send the topic’s IDs, your app environment, and optional attachments to the LobeHub support team.',
  'features.topicBugReport.title': 'Report bug',
  'group.desktop': 'Desktop',
  'group.general': 'General',
  'group.workspace': 'Workspace',
  'stage.alpha.desc':
    'Internal testing only. Not recommended for daily use yet — it may change or break at any time.',
  'stage.alpha.label': 'Alpha',
  'stage.beta.desc':
    'Relatively usable. The core flow works, while details are still being polished.',
  'stage.beta.label': 'Beta',
  'title': 'Labs',
};
