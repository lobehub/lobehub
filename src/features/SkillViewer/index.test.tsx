/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import SkillViewer from './index';

vi.mock('@lobehub/editor/react', () => ({ useEditor: () => ({}) }));

vi.mock('@/features/EditorCanvas', () => ({
  EditorCanvas: () => <div data-testid="skill-index" />,
}));

vi.mock('@/features/AgentSkillDetail/ContentViewer', () => ({
  default: ({ selectedFile }: { selectedFile: string }) => (
    <div data-testid="skill-file">{selectedFile}</div>
  ),
}));

vi.mock('@/features/FileTree', () => ({
  default: ({ onSelectFile }: { onSelectFile: (path: string) => void }) => (
    <div>
      <button onClick={() => onSelectFile('SKILL.md')}>SKILL.md</button>
      <button onClick={() => onSelectFile('learnings/LOG.md')}>LOG.md</button>
    </div>
  ),
}));

vi.mock('@/features/Portal/Document/SkillFrontmatterCard', () => ({
  default: () => <div data-testid="skill-frontmatter" />,
}));

const content = '---\nname: demo\ndescription: Demo skill\n---\n\n# Demo';
const files = [{ content: '# Log', path: 'learnings/LOG.md' }];

describe('SkillViewer', () => {
  it.each(['start', 'end'] as const)(
    'shows the frontmatter only while SKILL.md is selected (files at %s)',
    (filesPosition) => {
      render(
        <SkillViewer
          content={content}
          entityId="skill-1"
          files={files}
          filesPosition={filesPosition}
          notice={<div data-testid="notice" />}
        />,
      );

      expect(screen.getByTestId('skill-frontmatter')).toBeInTheDocument();

      fireEvent.click(screen.getByText('LOG.md'));
      expect(screen.getByTestId('skill-file')).toHaveTextContent('learnings/LOG.md');
      expect(screen.queryByTestId('skill-frontmatter')).not.toBeInTheDocument();
      // The notice is about the skill version, not SKILL.md: it stays.
      expect(screen.getByTestId('notice')).toBeInTheDocument();

      fireEvent.click(screen.getByText('SKILL.md'));
      expect(screen.getByTestId('skill-frontmatter')).toBeInTheDocument();
    },
  );
});
