'use client';

import { AuvApiName, AuvIdentifier } from '@lobechat/builtin-tool-auv';

import { defineFixtures, variants } from './_helpers';

/** Computer Use action examples for the gallery's streaming, loading, result, and failure modes. */
export const lobeAuv = defineFixtures({
  identifier: AuvIdentifier,
  fixtures: {
    [AuvApiName.runCommand]: variants([
      {
        args: {
          argv: ['invoke', 'input.clickPoint', '100', '200'],
          reasoning: 'Focus the search field',
        },
        label: 'Mouse action with reasoning',
        partialArgs: { reasoning: 'Focus the search' },
      },
      {
        args: {
          argv: ['invoke', 'input.typeText', "Arielle's Wish"],
          reasoning: 'Enter the song title',
        },
        label: 'Text input',
      },
      {
        args: { argv: ['invoke', 'input.pressKeys', 'return'], reasoning: 'Submit the search' },
        label: 'Keyboard action',
      },
      {
        args: { argv: ['invoke', 'display.capture'], reasoning: 'Check the current screen' },
        label: 'Capture screen',
        pluginState: {
          argv: ['invoke', 'display.capture'],
          exitCode: 0,
          images: [
            {
              mediaType: 'image/svg+xml',
              url: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1512" height="982"><rect width="1512" height="982" fill="#4a6fa5"/><rect x="180" y="140" width="1150" height="700" rx="16" fill="#f5f5f5"/></svg>')}`,
            },
          ],
        },
      },
      {
        args: { argv: ['invoke', 'display.capture'], reasoning: 'Check the current screen' },
        label: 'Capture without its image',
        pluginState: {
          argv: ['invoke', 'display.capture'],
          exitCode: 0,
          imageError:
            '[Image: capture.webp] (upload unavailable — not signed in; the model cannot view this image)',
          output: { status: 'completed' },
        },
      },
      {
        args: { argv: ['invoke', 'input.pressKeys', 'return', '--dry-run'] },
        label: 'Validate without input',
      },
      {
        args: { argv: ['invoke', 'display.list'] },
        label: 'List displays',
        partialArgs: { argv: ['invoke', 'display.'] },
        pluginState: {
          argv: ['invoke', 'display.list', '--json'],
          output: { displays: [{ id: 'display-1', name: 'Built-in display' }] },
        },
      },
      {
        args: {
          argv: ['setup', 'macos-helper', 'install'],
          reasoning: 'Install the LobeHub Computer Use helper',
        },
        label: 'macOS helper setup',
        pluginState: {
          argv: ['setup', 'macos-helper', 'install', '--json'],
          exitCode: 0,
          output: { helper_embedded: true, state: 'requires-approval' },
        },
      },
      {
        args: { argv: ['invoke', '--help'] },
        label: 'Command help',
        pluginState: { argv: ['invoke', '--help'], output: 'Available commands: display.list' },
      },
      {
        args: {},
        label: 'Waiting for arguments',
        partialArgs: {},
      },
      {
        args: { argv: ['invoke', 'display.capture'] },
        label: 'Capture permission denied',
        pluginError: {
          message: 'Screen recording permission is required to capture this display.',
          type: 'PluginServerError',
        },
      },
      {
        args: {
          argv: [
            'invoke',
            'display.capture',
            '--help',
            'Long argument with spaces and "quotes" to preview clipping inside a narrow tool header.',
          ],
        },
        label: 'Long arguments',
      },
    ]),
  },
});
