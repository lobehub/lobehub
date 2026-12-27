import { type BuiltinToolManifest } from '@lobechat/types';

import { AUV_COMMANDS } from './commands';
import { systemPrompt } from './systemRole';
import { AuvApiName, AuvIdentifier } from './types';

export const AuvManifest: BuiltinToolManifest = {
  // The desktop app always can; `lh connect` only when started with `--auv`. The
  // server runtime picks the client that reports the capability (see `auvRuntime`).
  deviceClients: ['desktop', 'cli'],
  executors: ['client', 'server'],
  api: [
    {
      defaultTimeoutMs: 120_000,
      description: `Use the computer by running a typed AUV CLI invoke command on the active desktop device. Pass arguments after the auv executable, for example ["invoke", "display.list"]. Commands: ${AUV_COMMANDS.join(', ')}. No other names exist; do not guess one. Use ["invoke", "display.capture", "--help"] to inspect a command's options, or ["invoke", "--help"] for what each command does on this device. Results include exitCode and parsed output, preserving structured failures on nonzero exits and artifacts[].file_path for captured images. A zero exit code does not verify the intended UI effect.`,
      humanIntervention: 'required',
      name: AuvApiName.runCommand,
      parameters: {
        properties: {
          reasoning: {
            description:
              'Briefly describe the purpose of this action for the user, in their language. This is displayed in the tool inspector and is not a CLI argument.',
            type: 'string',
          },
          argv: {
            description:
              'Arguments after the auv executable. The first argument must be "invoke". Do not include shell syntax or the executable name.',
            items: { type: 'string' },
            minItems: 2,
            type: 'array',
          },
        },
        required: ['argv'],
        type: 'object',
      },
    },
  ],
  identifier: AuvIdentifier,
  meta: {
    avatar: '🖱️',
    description:
      'Uses the active desktop device, including from Web through a connected device. Activate lobe-computer-use with activateTools only when the task needs native application controls, mouse or keyboard input, or screenshots. Do not activate for ordinary conversation, web research, or file and shell operations.',
    readme:
      'Interact with desktop applications, use mouse and keyboard controls, enter text, and capture the screen on the active device. View captured images to inspect the result of each step.',
    title: 'Computer Use',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
