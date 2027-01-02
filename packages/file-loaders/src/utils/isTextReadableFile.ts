export const TEXT_READABLE_FILE_TYPES = [
  // Plain Text & Markup
  'txt',
  'md',
  'markdown',
  'mdx',

  // Configuration & Data
  'json',
  'jsonc',
  'json5',
  'xml',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'csv',
  'env',
  'properties',

  // Web Development
  'html',
  'htm',
  'css',
  'scss',
  'less',
  'js',
  'jsx',
  'ts',
  'tsx',
  'mjs',
  'cjs',
  'mts',
  'cts',
  'vue',
  'svelte',
  'svg',

  // Scripting & Programming
  'php',
  'py',
  'rb',
  'java',
  'c',
  'cpp',
  'h',
  'hpp',
  'cs',
  'go',
  'rs',
  'swift',
  'kt',
  'sh',
  'bash',
  'bat',
  'ps1',
  'lua',
  'dart',
  'scala',
  'groovy',
  'gradle',

  // Hardware Description Languages
  'v',
  'sv',

  // LaTeX & Academic
  'tex',
  'sty',
  'cls',
  'bib',
  'bbl',

  // Other
  'log',
  'sql',
  'patch',
  'diff',
  'db', // Often text-based, like SQLite journals
];

/**
 * Extensions that have dedicated parsers in `loadFile`. These are not text but
 * are explicitly supported file types that we know how to extract text from.
 */
export const SPECIAL_PARSED_FILE_TYPES = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'pptx', 'ipynb'];

/**
 * Determine if a file can be read as text based on its extension.
 * @param fileType File extension (without the leading dot)
 * @returns Whether the file is likely text-readable
 */
export function isTextReadableFile(fileType: string): boolean {
  return TEXT_READABLE_FILE_TYPES.includes(fileType.toLowerCase());
}

/**
 * Packed or encoded data. Its bytes can be printable, as in base64, and still be of no use as text.
 */
const OPAQUE_FILE_TYPES = [
  '7z',
  'b64',
  'bin',
  'bz2',
  'dll',
  'dylib',
  'exe',
  'gz',
  'rar',
  'so',
  'tar',
  'tgz',
  'wasm',
  'xz',
  'zip',
];

/**
 * Whether the agent's `readFile` should refuse this extension before the file is opened. Any other
 * extension, known or not, is judged by the content: no list has every language (`.R`, `.ml`, `.scm`).
 */
export function isOpaqueFileType(fileType: string): boolean {
  return OPAQUE_FILE_TYPES.includes(fileType.toLowerCase());
}
