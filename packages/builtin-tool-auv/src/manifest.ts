import { type BuiltinToolManifest } from '@lobechat/types';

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
      description:
        'Use the computer by running a typed AUV CLI invoke command on the active desktop device. Pass arguments after the auv executable, for example ["invoke", "display.list"]. Command names differ between AUV versions: before the first other command, read ["invoke", "--help"] for the names on this device, and never guess one. Use ["invoke", "display.capture", "--help"] for the options of a command. Results include exitCode and parsed output, preserving structured failures on nonzero exits and, for display.capture, display.captureRegion and window.capture, the captured image itself or, when it is not attached, artifacts[].file_path. A zero exit code does not verify the intended UI effect. On macOS, ["setup", "macos-helper", "status" | "install" | "uninstall" | "open-accessibility-settings" | "open-background-items-settings"] manages the LobeHub Computer Use helper that locks and unlocks the Mac.',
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
              'Arguments after the auv executable. The first argument must be "invoke", or "setup" for a macOS helper setup command. Do not include shell syntax or the executable name.',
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
      "Uses the active desktop device, including from Web through a connected device. Activate builtin-computer-use with activateTools only when the task needs native application controls, mouse or keyboard input, or screenshots, including reading or sending messages in the user's own desktop chat apps (WeChat 微信, QQ, Slack, Feishu 飞书, Telegram and others). Do not activate for ordinary conversation, web research, or file and shell operations.",
    readme:
      'Interact with desktop applications, use mouse and keyboard controls, enter text, and capture the screen on the active device. Captured images come back with the call, to inspect the result of each step.',
    title: 'Computer Use',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
