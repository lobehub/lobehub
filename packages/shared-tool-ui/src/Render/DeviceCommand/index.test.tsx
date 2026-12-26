/**
 * @vitest-environment happy-dom
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RunCommandInspector } from '../../Inspector/RunCommand';
import RunCommandRender from '../RunCommand';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@lobehub/ui', () => ({
  Block: ({ children }: any) => <div data-testid="block">{children}</div>,
  CodeDiff: ({ fileName, language, newContent, oldContent }: any) => (
    <div
      data-filename={fileName}
      data-language={language}
      data-new={newContent}
      data-old={oldContent}
      data-testid="code-diff"
    />
  ),
  cx: (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' '),
  Flexbox: ({ children }: any) => <div>{children}</div>,
  Highlighter: ({ children, language }: any) => (
    <pre data-language={language} data-testid="highlighter">
      {children}
    </pre>
  ),
  Icon: () => <span data-testid="icon" />,
  MaterialFileTypeIcon: ({ filename }: any) => <span data-testid="file-icon">{filename}</span>,
  Text: ({ children }: any) => <span>{children}</span>,
}));

vi.mock('@lobehub/ui/stylex/cssVar.stylex', () => ({
  cssVar: {
    colorError: 'red',
    colorFillTertiary: '#eee',
    colorSuccess: 'green',
    colorText: '#111',
    colorTextDescription: '#666',
    colorTextQuaternary: '#999',
    fontFamilyCode: 'monospace',
  },
}));

vi.mock('../../styles', () => ({
  inspectorTextStyles: { root: 'inspector-root' },
  shinyTextStyles: { shinyText: 'shiny-text' },
}));

vi.mock('../RunCommand/AnsiOutput', () => ({
  default: ({ text }: { text: string }) => <pre data-testid="ansi-output">{text}</pre>,
}));

afterEach(cleanup);

const baseInspectorProps = {
  apiName: 'Bash',
  identifier: 'claude-code',
  isArgumentsStreaming: false,
  isLoading: false,
  toolCallId: 'tc_1',
};

const baseRenderProps = {
  apiName: 'Bash',
  identifier: 'claude-code',
  messageId: 'msg_1',
};

describe('RunCommandInspector + DeviceCommandInspector', () => {
  it('strips lh device exec device id boilerplate in the collapsed chip', () => {
    render(
      <RunCommandInspector
        {...baseInspectorProps}
        args={{ command: 'lh device exec 6a44284baf6d0fb1bb10c4ecac239879 -- git status --short' }}
        pluginState={{ exitCode: 0, isBackground: false, success: true }}
        translationKey="Bash"
      />,
    );

    expect(screen.getByText('builtins.deviceCommand.exec:')).toBeTruthy();
    expect(screen.getByText('git status --short')).toBeTruthy();
    expect(screen.queryByText(/6a44284baf6d0fb1bb10c4ecac239879/)).toBeNull();
  });

  it('shows file pill and +/- diff stats for lh device edit', () => {
    const diff = [
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,2 +1,3 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
      '+const c = 4;',
    ].join('\n');

    const { container } = render(
      <RunCommandInspector
        {...baseInspectorProps}
        args={{ command: `cat <<'EOF' | lh device edit src/app.ts\n{"old":"x","new":"y"}\nEOF` }}
        pluginState={{ exitCode: 0, isBackground: false, stdout: diff, success: true }}
        translationKey="Bash"
      />,
    );

    expect(screen.getByText('builtins.deviceCommand.edit:')).toBeTruthy();
    expect(screen.getByText('src/app.ts')).toBeTruthy();
    expect(container.textContent).toContain('2');
    expect(container.textContent).toContain('1');
  });

  it('shows primary file, line range, and extra count for batch lh device read', () => {
    render(
      <RunCommandInspector
        {...baseInspectorProps}
        args={{ command: 'lh device read src/a.ts src/b.ts src/c.ts --offset 10 --limit 50' }}
        pluginState={{ exitCode: 0, isBackground: false, success: true }}
        translationKey="Bash"
      />,
    );

    expect(screen.getByText('builtins.deviceCommand.read:')).toBeTruthy();
    expect(screen.getByText('src/a.ts')).toBeTruthy();
    expect(screen.getByText('+2')).toBeTruthy();
  });
});

describe('RunCommandRender + DeviceCommandRender', () => {
  it('renders native CodeDiff for lh device edit unified diff output', () => {
    const diff = [
      '--- a/src/foo.ts',
      '+++ b/src/foo.ts',
      '@@ -1,2 +1,2 @@',
      '-export const v = 1;',
      '+export const v = 2;',
    ].join('\n');

    render(
      <RunCommandRender
        {...baseRenderProps}
        args={{ command: 'lh device edit src/foo.ts --old "1" --new "2"' }}
        content={diff}
        pluginState={{ exitCode: 0, isBackground: false, stdout: diff, success: true }}
      />,
    );

    const codeDiff = screen.getByTestId('code-diff');
    expect(codeDiff.getAttribute('data-filename')).toBe('foo.ts');
    expect(codeDiff.getAttribute('data-language')).toBe('ts');
    expect(codeDiff.getAttribute('data-old')).toBe('export const v = 1;');
    expect(codeDiff.getAttribute('data-new')).toBe('export const v = 2;');
  });

  it('renders stripped remote command for lh device exec', () => {
    const command = 'lh device exec 6a44284baf6d0fb1bb10c4ecac239879 --cwd ~/repo -- bun test';
    render(
      <RunCommandRender
        {...baseRenderProps}
        args={{ command }}
        content="3 pass"
        pluginState={{ exitCode: 0, isBackground: false, stdout: '3 pass', success: true }}
      />,
    );

    expect(screen.getByTestId('highlighter').textContent).toBe('bun test');
    expect(screen.getByText('~/repo')).toBeTruthy();
    expect(screen.getByTestId('ansi-output').textContent).toBe('3 pass');
  });

  it('syntax-highlights single-file lh device read output without line-number gutters', () => {
    const stdout = '   1| const ok = true;\n   2| export default ok;\n';

    render(
      <RunCommandRender
        {...baseRenderProps}
        args={{ command: 'lh device read src/ok.ts' }}
        content={stdout}
        pluginState={{ exitCode: 0, isBackground: false, stdout, success: true }}
      />,
    );

    const hl = screen.getByTestId('highlighter');
    expect(hl.getAttribute('data-language')).toBe('ts');
    expect(hl.textContent).toBe('const ok = true;\nexport default ok;');
  });

  it('falls back to AnsiOutput when lh device edit fails', () => {
    render(
      <RunCommandRender
        {...baseRenderProps}
        args={{ command: 'lh device edit src/foo.ts --old "missing" --new "x"' }}
        content=""
        pluginState={{
          exitCode: 1,
          isBackground: false,
          stderr: 'No match found for `old` text',
          success: false,
        }}
      />,
    );

    expect(screen.queryByTestId('code-diff')).toBeNull();
    expect(screen.getByTestId('ansi-output').textContent).toBe('No match found for `old` text');
  });
});
