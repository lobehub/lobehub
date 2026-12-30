const content = `# lh topic - Conversation Topic Management

Manage conversation topics (chat sessions).

## Subcommands

- \`lh topic list [--agent-id <id>] [--parent-topic-id <id> | --opened-by-me] [-L <limit>] [--page <n>]\` - List topics with pagination; with \`--parent-topic-id\` only the topics opened from that one (any agent), \`--opened-by-me\` for the conversation you run in
- \`lh topic view <id> [-L <limit>] [--from <n>] [--to <n>] [--no-messages]\` - View topic details and its messages
- \`lh topic search <keywords> [--agent-id <id>]\` - Search topics by keywords
- \`lh topic create -t <title> [--agent-id <id>] [--favorite]\` - Create a topic
- \`lh topic edit <id> [-t <title>] [--favorite] [--no-favorite]\` - Update topic
- \`lh topic delete <ids...> [--yes]\` - Delete one or more topics
- \`lh topic stop <id>\` - Stop the topic's running turn (the runs you started)
- \`lh topic archive <id>\` / \`lh topic unarchive <id>\` - Archive a topic (it leaves the agent list; an auto-created worktree is cleaned up) or bring it back
- \`lh topic link-pr <github-pr-url> [--topic-id <id>] [--title <title>]\` - Link a GitHub pull request to a topic (defaults to the conversation you run in) so it shows in the topic's pull requests. It links the PR as if the user pasted it, which vouches for it (merge / close can then be offered on it), so only run it for a PR the user named or asked you to link
- \`lh topic send --new -c <text> [--parent-topic-id <id> | --detach]\` - Open a new topic; run inside a conversation it is linked to that conversation as its parent unless \`--detach\`
- \`lh topic recent [-L <limit>]\` - List recently accessed topics

## Threads

A thread is a side conversation branched off a message inside a topic.

- \`lh thread list --topic-id <id> [--json]\` - List threads in a topic
- \`lh thread list-all [--json]\` - List all your threads
- \`lh thread delete <id> [--remove-children] [--yes]\` - Delete a thread

## Tips

- Topics are associated with agents; use \`--agent-id\` to filter
- Use \`--json\` for structured output suitable for piping
- \`lh topic view\` shows 50 messages per page by default; page with \`--from\` / \`--to\`, or \`--no-messages\` for metadata only
- Topic ids start with \`tpc_\`. When the user pastes one, or a \`<refer_topic>\` tag carries one in its \`id\` attribute, read that conversation with \`lh topic view <id>\` (page long topics with \`--from\` / \`--to\`)
- When the prompt injects a \`<recent_topics>\` block (IM channels without a history-read API), use the \`id\` attribute with \`lh topic view <id>\` to read that session's full conversation
`;

export default content;
