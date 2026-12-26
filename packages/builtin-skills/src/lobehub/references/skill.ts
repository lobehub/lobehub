const content = `# lh skill - Skill Management

Manage agent skills (reusable prompt+resource bundles).

## Subcommands

- \`lh skill list [--source <builtin|market|user>]\` - List skills
- \`lh skill view <id>\` - View skill details
- \`lh skill create -n <name> -d <description> -c <content>\` - Create user skill
- \`lh skill edit <id> [-c <content>] [-n <name>] [-d <description>]\` - Update skill
- \`lh skill delete <id> [--yes]\` - Delete skill
- \`lh skill search <query>\` - Search skills
- \`lh skill install <source> [--branch <b>]\` - Install from GitHub/URL/marketplace
- \`lh skill resources <id>\` - List skill resource files
- \`lh skill read-resource <id> <path>\` - Read a skill resource file

## Sync with the skill folders on this computer

- \`lh skill status\` - Compare the folders in \`~/.agents/skills\`, \`~/.claude/skills\` and \`~/.codex/skills\` with the library
- \`lh skill push [skills...] [--all] [-m <note>] [--force]\` - Upload skills, by name or folder; each change is a new version
- \`lh skill pull [skills...] [--all] [--force]\` - Download skills to \`~/.agents/skills\`, linked into Claude Code
- \`lh skill sync [--include-new]\` - Bring every skill that was pushed or pulled before up to date, both ways; \`--include-new\` also downloads library skills this computer never had

\`--dry-run\` shows what would happen and \`--json\` prints the result of each skill. Exit code 1 means a skill needs a decision: on a conflict ask the user which side to keep before using \`--force\`. Never pass \`--allow-secrets\` unless the user confirms the file holds no real key.

## Tips

- Skills can be installed from GitHub repos, URLs, or the marketplace
- Use \`resources\` and \`read-resource\` to inspect skill reference files
`;

export default content;
