import { create } from '@bufbuild/protobuf';
import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import { describe, expect, it } from 'vitest';

import { ProposalSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { deviceArguments } from './deviceArguments';
import { type DeviceDirectory, directoryFeature } from './deviceDirectory';
import { canonicalDeviceRoot, containsDevicePath, withinDirectory } from './devicePaths';
import { type LockedTurn } from './state';

const directory: DeviceDirectory = {
  deviceId: 'target',
  ownerId: 'owner',
  path: '/work/checked',
  registeredRoot: '/work',
  revision: 'a'.repeat(64),
  sandbox: false,
  sandboxNetwork: false,
};
function wire(apiName: string, args: unknown, path = directory.path) {
  const turn = {
    row: { userId: 'owner', topicId: 'topic', agentId: 'agent', id: 'turn' },
    state: {},
  } as unknown as LockedTurn;
  const plan = create(PlanSchema, {
    features: [directoryFeature],
    tools: [
      {
        name: 'local',
        apiName,
        namespace: LocalSystemIdentifier,
        executor: 'device',
        target: 'target',
        approvalRequired: true,
        version: 1n,
        scopes: ['builtin', 'builtin'],
      },
    ],
  });
  const proposal = create(ProposalSchema, {
    target: 'target',
    definitionVersion: 1n,
    call: { name: 'local', argumentsJson: JSON.stringify(args) },
  });
  const { __loopDirectory, ...result } = JSON.parse(
    deviceArguments(turn, plan, { ...directory, path }, proposal)!,
  );
  expect(__loopDirectory).toEqual({ path, root: directory.registeredRoot });
  return result;
}
describe('directory-bound device arguments', () => {
  it('normalizes absolute roots using the device platform', () => {
    expect(canonicalDeviceRoot('/work/a/sub/../.')).toBe('/work/a');
    expect(canonicalDeviceRoot('C:\\Work\\a\\.')).toBe('C:\\Work\\a');
    expect(withinDirectory('C:\\Repo', 'docs\\notes.txt')).toBe('C:\\Repo\\docs\\notes.txt');
    expect(withinDirectory('\\\\server\\share\\Repo', 'notes')).toBe(
      '\\\\server\\share\\Repo\\notes',
    );
    expect(containsDevicePath('C:\\Repo', 'D:\\Repo')).toBe(false);
    expect(containsDevicePath('/repo', '/repo-copy')).toBe(false);
  });
  it.each([
    '../secret',
    '/etc/file',
    '/work/checked-other',
    '..\\other',
    '\\windows',
    'C:\\Work',
    'bad\0file',
  ])('blocks unrelated input %s', (path) => {
    expect(() => withinDirectory('/work/checked', path)).toThrow();
  });
  it.each([
    'D:\\Repo\\note',
    'C:note',
    'C:\\other',
    '\\\\?\\C:\\Repo\\note',
    '..\\other',
    'C:\\Repo\\file:secret',
  ])('blocks a Windows path outside the lease %s', (path) => {
    expect(() => withinDirectory('C:\\Repo', path)).toThrow();
  });
  it('keeps a search under the selected root and validates its pattern', () => {
    expect(wire('grepContent', { pattern: 'word', scope: './docs', cwd: '/etc' })).toEqual({
      pattern: 'word',
      scope: '/work/checked/docs',
    });
    expect(wire('globFiles', { pattern: '**/*.txt' })).toEqual({
      pattern: '**/*.txt',
      scope: directory.path,
    });
    expect(() => wire('globFiles', { scope: '../outside', pattern: '*.txt' })).toThrow();
    expect(() => wire('globFiles', { pattern: '../**/*.txt' })).toThrow();
    expect(() => wire('grepContent', { pattern: 'x', glob: '../../*' })).toThrow();
  });
  it('checks both move paths, file edits and off-contract overrides', () => {
    expect(
      wire('moveFiles', { items: [{ oldPath: 'before', newPath: 'after' }], cwd: 'elsewhere' }),
    ).toEqual({
      cwd: directory.path,
      items: [{ oldPath: '/work/checked/before', newPath: '/work/checked/after' }],
    });
    expect(() =>
      wire('moveFiles', { items: [{ oldPath: 'before', newPath: '../after' }] }),
    ).toThrow();
    expect(() => wire('editFile', { file_path: '../outside' })).toThrow();
    expect(() => wire('runCommand', { command: 'pwd', credentialKey: 'not-authorized' })).toThrow();
    expect(
      wire('readFile', {
        path: 'note',
        cwd: '/etc',
        sandbox: false,
        other: 'private',
        __loopDirectory: { root: '/', path: '/' },
      }),
    ).toEqual({ cwd: directory.path, path: '/work/checked/note' });
  });
});
