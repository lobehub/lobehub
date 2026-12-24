const content = `# lh file - File Management

Manage uploaded files.

## Subcommands

- \`lh file list [--kb-id <id>] [-L <limit>]\` - List files (optionally filter by knowledge base)
- \`lh file view <id>\` - View file details
- \`lh file delete <ids...> [--yes]\` - Delete one or more files
- \`lh file upload <path> [--json]\` - Upload a local file; prints its \`id\` and a \`url\` that keeps working
- \`lh file recent [-L <limit>]\` - List recently accessed files

## Tips

- In a workspace, a file you upload during a run is as visible as the agent you run as: public for a public agent, private for a private one
- Files can be associated with knowledge bases
- Use \`lh kb upload\` to upload new files to a knowledge base
`;

export default content;
