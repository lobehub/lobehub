// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { defineConfig } from '@lobehub/oxlint-config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { iconSizeOverrides } from './oxlint.mjs';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const oxlintBin = path.join(repoRoot, 'node_modules/.bin/oxlint');
const rule = 'icon-size(no-literal-size)';

describe('icon-size/no-literal-size', () => {
  let dir: string;

  const reportedLines = (source: string, file = 'Sample.tsx') => {
    writeFileSync(path.join(dir, file), source);
    const { stdout } = spawnSync(oxlintBin, ['-c', '.oxlintrc.json', '-f', 'json', file], {
      cwd: dir,
      encoding: 'utf8',
    });
    const { diagnostics } = JSON.parse(stdout) as {
      diagnostics: { code?: string; labels: { span: { line: number } }[] }[];
    };
    return diagnostics.filter((d) => d.code === rule).map((d) => d.labels[0].span.line);
  };

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'icon-size-'));
    const config = defineConfig(
      { sortImports: false, sortKeys: false },
      ...(iconSizeOverrides as Parameters<typeof defineConfig>[1][]),
    );
    writeFileSync(path.join(dir, '.oxlintrc.json'), JSON.stringify(config));
  });

  afterAll(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  it('reports hard-coded sizes on lobe-ui Icon and lucide components', () => {
    const lines = reportedLines(
      [
        "import { ICON_SIZE } from '@lobechat/const/iconSize';",
        "import { Icon as UiIcon } from '@lobehub/ui';",
        "import { CheckIcon, X } from 'lucide-react';",
        'export const A = () => <UiIcon icon={X} size={14} />;',
        'export const B = () => <CheckIcon size={12} />;',
        'export const C = (compact: boolean) => <X size={compact ? 12 : ICON_SIZE.sm} />;',
        'export const D = () => <UiIcon icon={X} size={{ size: 16, strokeWidth: 1.5 }} />;',
        'export const E = () => <X size="14" />;',
      ].join('\n'),
    );

    expect(lines).toEqual([4, 5, 6, 7, 8]);
  });

  it('accepts tokens, inherited sizes, and derived sizes', () => {
    const lines = reportedLines(
      [
        "import { ICON_DISPLAY_SIZE, ICON_SIZE } from '@lobechat/const/iconSize';",
        "import { ActionIcon, Icon } from '@lobehub/ui';",
        "import { CheckIcon, X } from 'lucide-react';",
        'export const A = () => <Icon icon={X} />;',
        'export const B = () => <CheckIcon size="1em" />;',
        'export const C = () => <Icon icon={X} size={ICON_SIZE.sm} />;',
        'export const D = (size: number) => <Icon icon={X} size={Math.round(size * 0.6)} />;',
        'export const E = () => <Icon icon={X} size={{ size: ICON_DISPLAY_SIZE.md, strokeWidth: 1.5 }} />;',
        "export const F = () => <Icon icon={X} size={'small'} />;",
        'export const G = () => <ActionIcon icon={X} size={16} />;',
      ].join('\n'),
    );

    expect(lines).toEqual([]);
  });

  it('reports any icon-like component, local or third-party', () => {
    const lines = reportedLines(
      [
        "import { ModelIcon } from '@lobehub/icons';",
        "import RunningGlyph from './RunningGlyph';",
        'export const A = ({ Icon }: { Icon: any }) => <Icon size={12} />;',
        'export const B = () => <ModelIcon model="gpt" size={24} />;',
        'export const C = () => <RunningGlyph size={13} />;',
      ].join('\n'),
    );

    expect(lines).toEqual([3, 4, 5]);
  });

  it('reports brand icons, iconSize props, icon factories and icon default sizes', () => {
    const lines = reportedLines(
      [
        "import { Github, Ollama } from '@lobehub/icons';",
        "import { Discord } from '@lobehub/ui/icons';",
        "import SiX from '@icons-pack/react-simple-icons/icons/SiX';",
        "import { NavItem } from './NavItem';",
        'export const A = () => <Github size={14} />;',
        'export const B = () => <Ollama.Avatar size={40} />;',
        'export const C = () => <Discord.Color size={16} />;',
        'export const D = () => <SiX size={16} />;',
        'export const E = () => <NavItem iconSize={16} title="x" />;',
        'export const F = (p: string) => getDeviceIcon(p, 18);',
        'export const DirIcon = ({ size = 16 }: { size?: number }) => <span>{size}</span>;',
        'export const getChannelIcon = (id: string, size = 24) => id + size;',
      ].join('\n'),
    );

    expect(lines).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('leaves box-sized controls and non-icon components alone', () => {
    const lines = reportedLines(
      [
        "import { ActionIcon, Avatar } from '@lobehub/ui';",
        "import { X } from 'lucide-react';",
        'export const A = () => <ActionIcon icon={X} size={16} />;',
        'export const B = () => <Avatar size={24} />;',
        'export const UserAvatar = ({ size = 40 }: { size?: number }) => <Avatar size={size} />;',
        'export const C = (n: number) => createNanoId(8) + n;',
      ].join('\n'),
    );

    expect(lines).toEqual([]);
  });
});
