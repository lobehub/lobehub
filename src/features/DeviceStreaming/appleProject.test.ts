import { describe, expect, it } from 'vitest';

import { detectAppleProject } from './appleProject';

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
    ).toEqual({ kind: 'workspace', name: 'MyApp.xcworkspace' });
  });

  it('finds a plain Xcode project', () => {
    expect(detectAppleProject([entry('README.md', false), entry('MyApp.xcodeproj')])).toEqual({
      kind: 'project',
      name: 'MyApp.xcodeproj',
    });
  });

  it('finds a Swift package', () => {
    expect(detectAppleProject([entry('Package.swift', false), entry('Sources')])).toEqual({
      kind: 'package',
      name: 'Package.swift',
    });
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
