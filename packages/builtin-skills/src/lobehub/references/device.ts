const content = `# lh device - The User's Connected Machines

Devices are the machines the user connected to LobeHub (the desktop app, or \`lh connect\`
on a server). Reach one to run shell commands there.

## Find a device

- \`lh device list [--workspace <id|slug>] [--json]\` - Devices this context can reach, with \`online\`, \`scope\` (\`personal\` / \`workspace\`) and \`owner\`
  - \`owner\` is \`you\` for the user's own machine and \`member: <name>\` for a colleague's shared one
  - \`LOAD\` / \`load.state\` says whether the machine can take heavy work (a full build, a simulator, a large test suite): \`idle\` yes, \`busy\` and \`full\` no, \`unknown\` it reported nothing. \`RUNS\` is agent runs now against how many it is meant to carry
- \`lh device status [--json]\` - How many devices are online

## Wake a cloud device

- \`lh device wake <deviceId>\` - Start a sleeping cloud device and wait until it is online (up to two minutes)
  - \`--no-wait\` return once the wake is accepted · \`--timeout <seconds>\` wait longer · \`--json\` prints \`{ deviceId, status }\`
  - Only cloud devices can be woken; an offline computer needs its owner to open LobeHub there

## Run commands

- \`lh device exec <deviceId> -- <command...>\` - Run a command there and stream its output; the exit code is the remote one
  - \`--cwd <dir>\` working directory on the device · \`-e KEY=VALUE\` extra env (repeatable) · \`-t\` / \`--no-tty\`
- The id is remembered for the conversation once the device answers, so later calls drop it:
  \`lh device exec -- <command...>\`
- \`lh device use <deviceId>\` - Switch the remembered device · \`lh device use\` shows it · \`lh device use --clear\` forgets it

## One-time passwords (Channel runs)

- \`lh device secret ask --label <text> --terminal <terminalId> [--device <deviceId>] [--reason <text>] [--json]\` - Post a card asking the user for a one-time password (\`sudo\`, \`ssh\` or any other command that hides what is typed) while an \`lh term\` session on that desktop is sitting at its password prompt; end your turn saying the card is there
- \`lh device secret ask --label <text> --field [--device <deviceId>] [--reason <text>] [--json]\` - Same, for a password field that currently has focus on that desktop
- \`lh device secret type <handle> [--terminal <terminalId>] [--device <deviceId>] [--json]\` - Type the one-time \`secret://…\` handle returned to your next run into the same target

## Tips

- If the user's message carries a \`<sent_from_device>\` tag and they do not name another machine, use that device
- "My computer" means a device with owner \`you\`. Never pick a colleague's device for it; if none of the user's own is online, say so
- Name the machine you ran on in your reply, and confirm before anything destructive there
- Always put \`--\` before the command, so its own flags are not read as \`lh\` options
`;

export default content;
