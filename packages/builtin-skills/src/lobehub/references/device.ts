const content = `# lh device - The User's Connected Machines

Devices are the machines the user connected to LobeHub (the desktop app, or \`lh connect\`
on a server). Reach one to run shell commands there.

## Find a device

- \`lh device list [--workspace <id|slug>] [--json]\` - Devices this context can reach, with \`online\`, \`scope\` (\`personal\` / \`workspace\`) and \`owner\`
  - \`owner\` is \`you\` for the user's own machine and \`member: <name>\` for a colleague's shared one
- \`lh device status [--json]\` - How many devices are online

## Run commands

- \`lh device exec <deviceId> -- <command...>\` - Run a command there and stream its output; the exit code is the remote one
  - \`--cwd <dir>\` working directory on the device · \`-e KEY=VALUE\` extra env (repeatable) · \`-t\` / \`--no-tty\`
- The id is remembered for the conversation once the device answers, so later calls drop it:
  \`lh device exec -- <command...>\`
- \`lh device use <deviceId>\` - Switch the remembered device · \`lh device use\` shows it · \`lh device use --clear\` forgets it

## Tips

- If the user's message carries a \`<sent_from_device>\` tag and they do not name another machine, use that device
- "My computer" means a device with owner \`you\`. Never pick a colleague's device for it; if none of the user's own is online, say so
- Name the machine you ran on in your reply, and confirm before anything destructive there
- Always put \`--\` before the command, so its own flags are not read as \`lh\` options
`;

export default content;
