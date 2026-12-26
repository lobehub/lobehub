const content = `# lh file - File Management

Manage uploaded files.

## Subcommands

- \`lh file list [--kb-id <id>] [-L <limit>]\` - List files (optionally filter by knowledge base)
- \`lh file view <id>\` - View file details
- \`lh file upload <path> [--parent-id <folderId>] [--json [fields]]\` - Upload a local file; prints its id and a link to it
- \`lh file edit <id> --parent-id <folderId>\` - Move a file to a folder (\`--parent-id null\` moves it out)
- \`lh file delete <ids...> [--yes]\` - Delete one or more files
- \`lh file upload <path> [--json]\` - Upload a local file; prints its \`id\` and a \`url\` that keeps working
- \`lh file recent [-L <limit>]\` - List recently accessed files
- \`lh file kb-items <id> [-L <limit>]\` - List the knowledge base items associated with a file

## Tips

- In a workspace, a file you upload during a run is as visible as the agent you run as: public for a public agent, private for a private one
- Files can be associated with knowledge bases
- To show someone a local file or image, run \`lh file upload <path> --json\` and put the returned \`url\` in your reply; \`appUrl\` opens the file's page in LobeHub
- To put the file in a knowledge base, use \`lh kb upload <kbId> <filePath>\` instead
- To upload something from the web, download it first and upload the local copy
- There is no download subcommand: \`lh file view <id> --json\` returns the file's \`url\`, fetch that
`;

export default content;
