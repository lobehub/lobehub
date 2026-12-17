export type AppleProjectKind = 'package' | 'project' | 'workspace';

export interface AppleProject {
  kind: AppleProjectKind;
  name: string;
}

interface DirectoryEntry {
  isDirectory: boolean;
  name: string;
}

/**
 * The Apple app project at the top of a working directory, if any: an Xcode workspace (which wraps
 * the project, so it wins), an Xcode project, or a Swift package.
 */
export const detectAppleProject = (entries: DirectoryEntry[]): AppleProject | undefined => {
  const bundle = (extension: string) =>
    entries.find((entry) => entry.isDirectory && entry.name.endsWith(extension));
  const workspace = bundle('.xcworkspace');
  if (workspace) return { kind: 'workspace', name: workspace.name };
  const project = bundle('.xcodeproj');
  if (project) return { kind: 'project', name: project.name };
  const manifest = entries.find((entry) => !entry.isDirectory && entry.name === 'Package.swift');
  if (manifest) return { kind: 'package', name: manifest.name };
  return undefined;
};
