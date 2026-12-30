// Everything else is bundled into dist; only packages with native bindings or bundled
// binaries stay in node_modules (unresolvable optional peers are listed so rolldown skips them).
export const honoNativeExternals = [
  '@napi-rs/canvas',
  '@react-email/render',
  'arktype',
  'bufferutil',
  'canvas',
  'effect',
  'ffmpeg-static',
  'kerberos',
  // Reads its WebAssembly from beside its own files (`loro_wasm_bg.wasm`), which a bundle loses.
  'loro-crdt',
  'pg-native',
  'sharp',
  'sury',
  'typebox',
  'utf-8-validate',
  'zipfile',
  'zlib-sync',
  'zod-openapi',
];
