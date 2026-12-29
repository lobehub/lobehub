import { describe, expect, it, vi } from 'vitest';

import { detectAppleProject, findAppleProject } from './appleProject';

const entry = (name: string, isDirectory = true) => ({
  isDirectory,
  name,
  path: `/Users/me/MyApp/${name}`,
  relativePath: name,
});

describe('detectAppleProject', () => {
  it('prefers the workspace over the project it wraps', () => {
    expect(
      detectAppleProject([entry('MyApp.xcodeproj'), entry('MyApp.xcworkspace'), entry('Pods')]),
    ).toBe('MyApp.xcworkspace');
  });

  it('finds a plain Xcode project', () => {
    expect(detectAppleProject([entry('README.md', false), entry('MyApp.xcodeproj')])).toBe(
      'MyApp.xcodeproj',
    );
  });

  it('finds a Swift package', () => {
    expect(detectAppleProject([entry('Package.swift', false), entry('Sources')])).toBe(
      'Package.swift',
    );
  });

  it('ignores files that only look like bundles and unrelated folders', () => {
    expect(
      detectAppleProject([
        entry('notes.xcodeproj', false),
        entry('src'),
        entry('package.json', false),
      ]),
    ).toBeUndefined();
  });
});

describe('findAppleProject', () => {
  const lister = (tree: Record<string, ReturnType<typeof entry>[]>) =>
    vi.fn(async (relativePath: string) => tree[relativePath]);

  it('looks in the ios folder of a cross-platform repository', async () => {
    const list = lister({
      '': [entry('android'), entry('ios'), entry('package.json', false)],
      'ios': [entry('Lobot.xcodeproj'), entry('Tests')],
    });
    expect(await findAppleProject(list)).toBe('Lobot.xcodeproj');
  });

  it('prefers the project at the top and does not read further', async () => {
    const list = lister({
      '': [entry('MyApp.xcodeproj'), entry('ios')],
      'ios': [entry('Other.xcodeproj')],
    });
    expect(await findAppleProject(list)).toBe('MyApp.xcodeproj');
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('finds nothing without an ios folder or when the directory cannot be listed', async () => {
    const list = lister({ '': [entry('src'), entry('ios', false)] });
    expect(await findAppleProject(list)).toBeUndefined();
    expect(list).toHaveBeenCalledTimes(1);
    expect(await findAppleProject(lister({}))).toBeUndefined();
  });
});
