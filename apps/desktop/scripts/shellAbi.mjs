import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ABI_FILE = 'apps/desktop/shell/abi.json';

const TRACKED_INPUTS = [
  'apps/desktop/shell',
  'locales/en-US/electron.json',
  'locales/zh-CN/electron.json',
  'apps/desktop/patches',
  'apps/desktop/build',
  'apps/desktop/electron-builder.mjs',
  'apps/desktop/scripts/packBuiltinCore.mjs',
  'apps/desktop/scripts/assembleCore.mjs',
  'apps/desktop/native-deps.config.mjs',
  'apps/desktop/module-deps.config.mjs',
  'apps/desktop/external-runtime-deps.config.mjs',
  'apps/desktop/stream-mac.config.json',
  'apps/desktop/scripts/streamMacApps.mjs',
];
// The native streaming apps the shell carries in Contents/Helpers once stream-mac.config.json says
// it bundles them: a core cannot update them, and it talks to the helper they contain.
const STREAM_MAC_CONFIG = 'apps/desktop/stream-mac.config.json';
const STREAM_MAC_INPUTS = [
  'apps/stream-mac/Package.swift',
  'apps/stream-mac/Package.resolved',
  'apps/stream-mac/Resources',
  'apps/stream-mac/Sources',
  'apps/stream-mac/scripts',
  'apps/stream-mac/vendor',
  'packages/mac-media/Package.swift',
  'packages/mac-media/Sources',
];
// set-desktop-version copies icon-<channel>.* over these before packaging; the variants stay hashed.
const EXCLUDED =
  /^apps\/desktop\/(?:shell\/(?:abi\.json$|update\/strings\.json$|__tests__\/)|build\/(?:icon\.png|icon\.ico|Icon\.icns)$)/;

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

const stableJson = (value) =>
  value && typeof value === 'object'
    ? `{${Object.keys(value)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
        .join(',')}}`
    : JSON.stringify(value);

const gitLsFiles = (root, patterns) =>
  execFileSync('git', ['ls-files', '-z', '--', ...patterns], { cwd: root })
    .toString()
    .split('\0')
    .filter(Boolean);

const lockEntries = (lockText, depNames) => {
  const section = lockText.split(/^packages:\n/m)[1]?.split(/^\S/m)[0] ?? '';
  return section
    .split(/\n(?= {2}\S)/)
    .map((block) => block.trim())
    .filter((block) => {
      const key = block.split('\n')[0].replaceAll(/^'|':?$|:$/g, '');
      return depNames.has(key.slice(0, key.lastIndexOf('@')));
    })
    .sort();
};

export const shellAbiInputs = ({ root = REPO_ROOT, publicKey = '' } = {}) => {
  const read = (file) => fs.readFileSync(path.join(root, file));
  const pkg = JSON.parse(read('apps/desktop/package.json'));
  const nativePackageDirs = gitLsFiles(root, ['packages/*/binding.gyp']).map((file) =>
    path.posix.dirname(file),
  );
  const configFile = path.join(root, STREAM_MAC_CONFIG);
  const streamMacBundled =
    fs.existsSync(configFile) && JSON.parse(fs.readFileSync(configFile, 'utf8')).bundled === true;
  const files = gitLsFiles(root, [
    ...TRACKED_INPUTS,
    ...nativePackageDirs,
    ...(streamMacBundled ? STREAM_MAC_INPUTS : []),
  ])
    .filter((file) => !EXCLUDED.test(file))
    .sort();

  return [
    stableJson({
      deps: pkg.dependencies,
      electron: pkg.devDependencies?.electron,
      sandbox: pkg.devDependencies?.['@anthropic-ai/sandbox-runtime'],
    }),
    ...files.map((file) => {
      // Hash the source of the generated shell copy, not unrelated Core translations.
      const content = file.startsWith('locales/')
        ? stableJson(
            Object.fromEntries(
              Object.entries(JSON.parse(read(file))).filter(([key]) =>
                key.startsWith('startupUpdate.'),
              ),
            ),
          )
        : read(file);
      return `${sha256(content)}  ${file}`;
    }),
    ...lockEntries(
      read('apps/desktop/pnpm-lock.yaml').toString(),
      new Set(Object.keys(pkg.dependencies ?? {})),
    ),
    sha256(publicKey.replaceAll('\r', '').trim()),
  ].join('\n');
};

export const computeShellAbi = (options) => sha256(shellAbiInputs(options));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const publicKey = (process.env.RENDERER_OTA_PUBLIC_KEY ?? '').replaceAll('\r', '').trim();
  const shellAbi = computeShellAbi({ publicKey });
  if (process.argv.includes('--write')) {
    const { version } = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'apps/desktop/package.json'), 'utf8'),
    );
    fs.writeFileSync(
      path.join(REPO_ROOT, ABI_FILE),
      JSON.stringify({ publicKey, shellAbi, shellVersion: version }, null, 2) + '\n',
    );
  }
  console.log(shellAbi);
}
