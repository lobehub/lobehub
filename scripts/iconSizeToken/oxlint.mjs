import { fileURLToPath } from 'node:url';

const pluginEntry = {
  name: 'icon-size',
  specifier: fileURLToPath(new URL('./oxlintPlugin.mjs', import.meta.url)),
};

export const iconSizeOverrides = [
  {
    files: ['**/*.tsx'],
    excludeFiles: [
      '**/*.test.tsx',
      '**/__tests__/**',
      '**/*.stories.tsx',
      'packages/style-equivalence/**',
    ],
    jsPlugins: [pluginEntry],
    rules: {
      'icon-size/no-literal-size': 'error',
    },
  },
];
