import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// What Xcode's own Device Hub draws an iPhone Duo with. It is Apple's: read from the user's Xcode
// when it is needed, never copied, shipped or sent to another computer.
const MODEL_IN_XCODE =
  'SharedFrameworks/DeviceKit.framework/Versions/A/PlugIns/CoreDevicePopDeviceKitExtension.devicekitplugin/Contents/Resources/V68.usdz';

/** Xcode's model of a foldable iPhone, or nothing on a Mac without an Xcode that has one. */
export const readFoldableModel = async (): Promise<Uint8Array | undefined> => {
  try {
    const { stdout } = await execFileAsync('xcode-select', ['-p']);
    return await readFile(path.join(stdout.trim(), '..', MODEL_IN_XCODE));
  } catch {
    return undefined;
  }
};
