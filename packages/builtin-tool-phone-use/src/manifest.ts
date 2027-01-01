import { type BuiltinToolManifest } from '@lobechat/types';

import { systemPrompt } from './systemRole';
import { PhoneUseApiName, PhoneUseIdentifier } from './types';

const reasoningProperty = {
  description:
    'Brief user-facing purpose of this phone step in the user language (displayed in the inspector).',
  type: 'string',
};

export const PhoneUseManifest: BuiltinToolManifest = {
  api: [
    {
      description:
        'Check whether macOS iPhone Mirroring is available, whether Screen Recording and Accessibility permissions are granted, and whether the iPhone Mirroring window is currently open.',
      name: PhoneUseApiName.getStatus,
      parameters: {
        properties: {
          reasoning: reasoningProperty,
        },
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 30_000,
      description:
        'Launch (if closed) and focus macOS iPhone Mirroring, then capture the current mirrored iPhone screen so you can inspect whether it is live or waiting for authentication.',
      name: PhoneUseApiName.connect,
      parameters: {
        properties: {
          launchIfClosed: {
            description:
              'Launch iPhone Mirroring.app automatically if it is not open (default true).',
            type: 'boolean',
          },
          reasoning: reasoningProperty,
          timeoutMs: {
            description:
              'Max milliseconds to wait for the mirror window after launch (1000..30000).',
            type: 'number',
          },
        },
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 45_000,
      description:
        'Capture a fresh screenshot of only the iPhone Mirroring window (returns capture.screenshotPath for readFile). Optionally run OCR text lookup with findText.',
      name: PhoneUseApiName.observe,
      parameters: {
        properties: {
          findText: {
            description:
              'Optional text query to locate via Apple Vision OCR inside the iPhone Mirroring window. Omit when a screenshot alone is enough.',
            type: 'string',
          },
          reasoning: reasoningProperty,
        },
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 30_000,
      description:
        'Open an iPhone app by name via iPhone Mirroring Spotlight (Cmd+3 -> enter app name -> Return) and capture the resulting screen.',
      name: PhoneUseApiName.openApp,
      parameters: {
        properties: {
          appName: {
            description: 'Visible iOS app name, e.g. "微信", "X", "时钟", "Settings", "Safari".',
            type: 'string',
          },
          method: {
            description: 'Text entry strategy for Spotlight: auto (default), paste, or type.',
            enum: ['auto', 'paste', 'type'],
            type: 'string',
          },
          reasoning: reasoningProperty,
          settleMs: {
            description: 'Milliseconds to wait after pressing Return before capturing (200..5000).',
            type: 'number',
          },
        },
        required: ['appName'],
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 45_000,
      description:
        'Tap inside the mirrored iPhone screen either by normalized window coordinates (x, y in 0..1) or by visible OCR text label.',
      name: PhoneUseApiName.tap,
      parameters: {
        properties: {
          captureAfter: {
            description: 'Capture a fresh screenshot after tapping (default false).',
            type: 'boolean',
          },
          doubleTap: {
            description: 'Send a double-tap instead of a single tap.',
            type: 'boolean',
          },
          index: {
            description: 'Zero-based match index when tapping by text (default 0).',
            type: 'integer',
          },
          inputPolicy: {
            description: 'Delivery policy: foreground-preferred (default) or background-preferred.',
            enum: ['foreground-preferred', 'background-preferred'],
            type: 'string',
          },
          normalized: {
            description:
              'Interpret x/y as normalized 0..1 inside the iPhone window (default true when in 0..1).',
            type: 'boolean',
          },
          reasoning: reasoningProperty,
          text: {
            description: 'Visible text label to locate and tap via OCR.',
            type: 'string',
          },
          x: {
            description:
              'Horizontal coordinate (0..1 normalized from left edge, or window-local points).',
            type: 'number',
          },
          y: {
            description:
              'Vertical coordinate (0..1 normalized from top edge, or window-local points).',
            type: 'number',
          },
        },
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 30_000,
      description:
        'Scroll or swipe inside the mirrored iPhone screen. "up" reveals lower content (scrolls down); "down" scrolls up or pulls to refresh; "left"/"right" swipes horizontally.',
      name: PhoneUseApiName.swipe,
      parameters: {
        properties: {
          captureAfter: {
            description: 'Capture a fresh screenshot after swiping (default false).',
            type: 'boolean',
          },
          direction: {
            description: 'Finger movement direction.',
            enum: ['up', 'down', 'left', 'right'],
            type: 'string',
          },
          distance: {
            description: 'Gesture distance: short, medium (default), or long.',
            enum: ['short', 'medium', 'long'],
            type: 'string',
          },
          durationMs: {
            description: 'Gesture duration in milliseconds (80..3000, default 350).',
            type: 'number',
          },
          mode: {
            description:
              'auto (default: smooth scroll for up/down, drag for left/right), scroll, or drag.',
            enum: ['auto', 'scroll', 'drag'],
            type: 'string',
          },
          reasoning: reasoningProperty,
          x: {
            description: 'Optional normalized anchor X (0.1..0.9, default 0.5).',
            type: 'number',
          },
          y: {
            description: 'Optional normalized anchor Y (0.15..0.85, default 0.5).',
            type: 'number',
          },
        },
        required: ['direction'],
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 30_000,
      description:
        'Enter text into the currently focused iPhone text field via iPhone Mirroring. Never use this for passwords, passcodes, or verification codes.',
      name: PhoneUseApiName.typeText,
      parameters: {
        properties: {
          captureAfter: {
            description: 'Capture a fresh screenshot after entering text (default false).',
            type: 'boolean',
          },
          method: {
            description: 'auto (type for ASCII, paste for CJK/Unicode), paste, or type.',
            enum: ['auto', 'paste', 'type'],
            type: 'string',
          },
          reasoning: reasoningProperty,
          submit: {
            description: 'Press Return after entering text (default false).',
            type: 'boolean',
          },
          text: {
            description: 'Text to type into the focused iPhone field.',
            type: 'string',
          },
        },
        required: ['text'],
        type: 'object',
      },
    },
    {
      defaultTimeoutMs: 20_000,
      description:
        'Send a macOS iPhone Mirroring shortcut: home (Cmd+1), app_switcher (Cmd+2), spotlight (Cmd+3), enter, escape, or backspace.',
      name: PhoneUseApiName.pressShortcut,
      parameters: {
        properties: {
          captureAfter: {
            description: 'Capture a fresh screenshot after sending the shortcut (default false).',
            type: 'boolean',
          },
          reasoning: reasoningProperty,
          shortcut: {
            enum: ['home', 'app_switcher', 'spotlight', 'enter', 'escape', 'backspace'],
            type: 'string',
          },
        },
        required: ['shortcut'],
        type: 'object',
      },
    },
    {
      description:
        'Pause phone automation and hand off to the user for Touch ID, Face ID, lock screen, password, OTP, captcha, or payment confirmation. Sends no input and takes no screenshot.',
      name: PhoneUseApiName.requestUserTakeover,
      parameters: {
        properties: {
          instructions: {
            description: 'Clear instructions telling the user what to complete manually.',
            type: 'string',
          },
          reason: {
            enum: ['unlock', 'authentication', 'captcha', 'payment', 'mirror_connect', 'other'],
            type: 'string',
          },
          reasoning: reasoningProperty,
        },
        required: ['reason', 'instructions'],
        type: 'object',
      },
    },
  ],
  deviceClients: ['desktop'],
  executors: ['client', 'server'],
  identifier: PhoneUseIdentifier,
  meta: {
    avatar: '📱',
    description:
      'Control the user iPhone through macOS iPhone Mirroring without Xcode or USB setup. Activate lobe-phone-use when the user asks to view, open, browse, or operate apps on their iPhone.',
    readme:
      'Connects to Apple iPhone Mirroring on macOS to inspect the mirrored iPhone screen, open iOS apps via Spotlight, tap, swipe, enter text, and pause safely for Face ID or password takeover.',
    title: 'Phone Use',
  },
  systemRole: systemPrompt,
  type: 'builtin',
};
