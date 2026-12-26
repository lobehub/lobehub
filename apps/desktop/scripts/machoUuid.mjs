import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const MH_MAGIC = 0xfe_ed_fa_ce;
const MH_MAGIC_64 = 0xfe_ed_fa_cf;
const FAT_MAGIC = 0xca_fe_ba_be;
const FAT_MAGIC_64 = 0xca_fe_ba_bf;
const LC_UUID = 0x1b;

const sliceOffsets = (binary) => {
  const magic = binary.readUInt32BE(0);
  if (magic !== FAT_MAGIC && magic !== FAT_MAGIC_64) return [0];
  const count = binary.readUInt32BE(4);
  const entrySize = magic === FAT_MAGIC ? 20 : 32;
  return Array.from({ length: count }, (_, index) => {
    const at = 8 + index * entrySize + 8;
    return magic === FAT_MAGIC ? binary.readUInt32BE(at) : Number(binary.readBigUInt64BE(at));
  });
};

const uuidOffset = (binary, base) => {
  const magic = binary.readUInt32LE(base);
  if (magic !== MH_MAGIC && magic !== MH_MAGIC_64) {
    throw new Error(`Not a little-endian Mach-O slice at offset ${base}`);
  }
  const commandCount = binary.readUInt32LE(base + 16);
  let offset = base + (magic === MH_MAGIC_64 ? 32 : 28);
  for (let index = 0; index < commandCount; index += 1) {
    if (binary.readUInt32LE(offset) === LC_UUID) return offset + 8;
    offset += binary.readUInt32LE(offset + 4);
  }
  throw new Error(`Mach-O slice at offset ${base} has no LC_UUID`);
};

const formatUuid = (bytes) => {
  const hex = Buffer.from(bytes).toString('hex').toUpperCase();
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
};

const assertMachO = (binary) => {
  if (binary.length < 32) throw new Error('Not a Mach-O file: too short');
  const be = binary.readUInt32BE(0);
  const le = binary.readUInt32LE(0);
  if (![FAT_MAGIC, FAT_MAGIC_64].includes(be) && ![MH_MAGIC, MH_MAGIC_64].includes(le)) {
    throw new Error('Not a Mach-O file');
  }
};

export const readMachOUuids = (binary) => {
  assertMachO(binary);
  return sliceOffsets(binary).map((base) => {
    const at = uuidOffset(binary, base);
    return formatUuid(binary.subarray(at, at + 16));
  });
};

// Local network privacy identifies a program by its main executable's LC_UUID. Electron ships the
// same prebuilt binaries to every app, so an unmodified LobeHub shares its UUID with Electron.app and
// every app on that Electron version, and macOS files LobeHub's local network access under whichever
// it saw first: LobeHub gets no prompt or Settings entry, and its LAN sends fail with EHOSTUNREACH.
export const rewriteMachOUuids = (binary, seed) => {
  assertMachO(binary);
  return sliceOffsets(binary).map((base) => {
    const at = uuidOffset(binary, base);
    const from = formatUuid(binary.subarray(at, at + 16));
    const next = createHash('sha256').update(`${seed}\0${from}`).digest().subarray(0, 16);
    next[6] = (next[6] & 0x0f) | 0x40;
    next[8] = (next[8] & 0x3f) | 0x80;
    next.copy(binary, at);
    return { from, to: formatUuid(next) };
  });
};

const helperExecutables = async (appPath) => {
  const frameworks = path.join(appPath, 'Contents', 'Frameworks');
  const entries = await fs.readdir(frameworks, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith('.app')) continue;
    const macos = path.join(frameworks, entry.name, 'Contents', 'MacOS');
    for (const name of await fs.readdir(macos)) files.push(path.join(macos, name));
  }
  return files;
};

export const uniquifyAppExecutableUuids = async (appPath, seed) => {
  const macos = path.join(appPath, 'Contents', 'MacOS');
  const files = [
    ...(await fs.readdir(macos)).map((name) => path.join(macos, name)),
    ...(await helperExecutables(appPath)),
  ];
  const changed = [];
  for (const file of files) {
    const relative = path.relative(appPath, file).split(path.sep).join('/');
    const binary = await fs.readFile(file);
    const changes = rewriteMachOUuids(binary, `${seed}\0${relative}`);
    await fs.writeFile(file, binary);
    changed.push({ changes, file: relative });
  }
  return changed;
};
