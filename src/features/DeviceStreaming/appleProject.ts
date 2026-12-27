interface DirectoryEntry {
  isDirectory: boolean;
  name: string;
}

/**
 * The name of the Apple app project at the top of a working directory, if any: an Xcode workspace
 * (which wraps the project, so it wins), an Xcode project, or a Swift package.
 */
export const detectAppleProject = (entries: DirectoryEntry[]): string | undefined => {
  const bundle = (extension: string) =>
    entries.find((entry) => entry.isDirectory && entry.name.endsWith(extension));
  const workspace = bundle('.xcworkspace');
  if (workspace) return workspace.name;
  const project = bundle('.xcodeproj');
  if (project) return project.name;
  const manifest = entries.find((entry) => !entry.isDirectory && entry.name === 'Package.swift');
  if (manifest) return manifest.name;
  return undefined;
};

const IOS_DIRECTORY = 'ios';

/**
 * The name of the Apple app project of a repository: at its top, or in the `ios` folder where
 * cross-platform ones (React Native, Flutter, a native app per platform) keep it.
 */
export const findAppleProject = async (
  listDirectory: (relativePath: string) => Promise<DirectoryEntry[] | undefined>,
): Promise<string | undefined> => {
  const top = (await listDirectory('')) ?? [];
  const project = detectAppleProject(top);
  if (project) return project;
  if (!top.some((entry) => entry.isDirectory && entry.name === IOS_DIRECTORY)) return undefined;
  return detectAppleProject((await listDirectory(IOS_DIRECTORY)) ?? []);
};
