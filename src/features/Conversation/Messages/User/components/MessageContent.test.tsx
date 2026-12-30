import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import MessageContent from './MessageContent';

vi.mock('@/features/Conversation/Markdown', () => ({
  default: ({ children }: any) => <div data-testid="markdown-message">{children}</div>,
}));

vi.mock('../../../hooks/useStartTopicConversation', () => ({
  useStartTopicConversation: () => undefined,
}));

vi.mock('../../../store', () => ({
  useConversationStore: (selector: any) => selector({ dbMessages: [] }),
}));

vi.mock('../useMarkdown', () => ({
  useMarkdown: () => ({}),
}));

vi.mock('@/components/CollapsibleContent', () => ({
  default: ({ children }: any) => <div data-testid="collapsible">{children}</div>,
}));

vi.mock('./RichTextMessage', () => ({
  default: ({ editorState }: any) => (
    <div data-testid="rich-message">{JSON.stringify(editorState)}</div>
  ),
}));

vi.mock('./FileListViewer', () => ({
  default: () => null,
}));
vi.mock('./ImageFileListViewer', () => ({
  default: () => null,
}));
vi.mock('./VideoFileListViewer', () => ({
  default: () => null,
}));
vi.mock('./AudioFileListViewer', () => ({
  default: ({ items, messageId }: any) => (
    <div data-message-id={messageId} data-testid="audio-viewer">
      {items.length}
    </div>
  ),
}));

describe('User MessageContent', () => {
  it("renders a card button's message as its readable line, without the action block", () => {
    render(
      <MessageContent
        createdAt={Date.now()}
        id={'msg-card'}
        role={'user'}
        updatedAt={Date.now()}
        content={
          '「Innei」 · 写一段自我介绍\n<a2ui_action>{"action":{"context":{"tone":"formal"},"name":"followUp","surfaceId":"innei-profile","timestamp":"2026-12-03T07:46:31.269Z","userMessage":"写一段自我介绍"},"version":"1.0"}</a2ui_action>'
        }
      />,
    );

    expect(screen.getByTestId('markdown-message')).toHaveTextContent('写一段自我介绍');
    expect(document.body.textContent).toContain('formal');
    expect(document.body.textContent).not.toContain('a2ui_action');
    expect(document.body.textContent).not.toContain('surfaceId');
  });

  it('keeps the referenced-message markup out of a bot-channel message body', () => {
    render(
      <MessageContent
        createdAt={Date.now()}
        id={'msg-ref'}
        role={'user'}
        updatedAt={Date.now()}
        content={
          '<speaker id="1" username="jianxu" nickname="JianXu" />\n<referenced_message sender="Bob">@Lobo 帮 @Shadow Arvin 查一下明天的天气</referenced_message>\n你怎么看'
        }
      />,
    );

    expect(screen.getByTestId('markdown-message')).toHaveTextContent('你怎么看');
    expect(screen.queryByTestId('referenced-message')).toBeNull();
    expect(document.body.textContent).not.toContain('<referenced_message');
    expect(document.body.textContent).not.toContain('<speaker');
  });

  it('folds the Channel context open and shut on click, without taking the focus', () => {
    render(
      <MessageContent
        createdAt={Date.now()}
        id={'msg-channel'}
        role={'user'}
        updatedAt={Date.now()}
        content={[
          '<channel_message from="Innei" type="user" boundary="b1">\nearlier message\n</channel_message boundary="b1">',
          '<channel_request from="Innei" type="user" id="m1" to="Justin" boundary="b1">\nfix this\n</channel_request boundary="b1">',
        ].join('\n')}
      />,
    );

    const toggle = screen.getByRole('button', { expanded: false });
    // `fireEvent` returns false once the default action, here taking the focus, is prevented.
    expect(fireEvent.mouseDown(toggle)).toBe(false);

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    // Only the request is clamped, so opening the context cannot cut the message short.
    const clamps = screen.getAllByTestId('collapsible');
    expect(clamps).toHaveLength(1);
    expect(clamps[0]).toHaveTextContent('fix this');
    expect(clamps[0]).not.toContainElement(screen.getByText('earlier message'));

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('earlier message')).not.toBeInTheDocument();
  });

  it('should prefer rich text rendering when editorData exists', () => {
    render(
      <MessageContent
        content={'markdown-content'}
        createdAt={Date.now()}
        id={'msg-1'}
        role={'user'}
        updatedAt={Date.now()}
        editorData={{
          root: {
            children: [{ children: [{ text: 'rich', type: 'text' }], type: 'paragraph' }],
            type: 'root',
            version: 1,
          },
        }}
      />,
    );

    expect(screen.getByTestId('rich-message')).toBeInTheDocument();
    expect(screen.queryByTestId('markdown-message')).not.toBeInTheDocument();
  });

  /**
   * Regression: an image-only message persists the composer's empty paragraph,
   * which rendered a blank line above the images.
   */
  it('should not render a text body for an empty editor paragraph', () => {
    render(
      <MessageContent
        content={''}
        createdAt={Date.now()}
        editorData={{ root: { children: [{ children: [], type: 'paragraph' }], type: 'root' } }}
        id={'msg-image-only'}
        role={'user'}
        updatedAt={Date.now()}
      />,
    );

    expect(screen.queryByTestId('rich-message')).not.toBeInTheDocument();
    expect(screen.queryByTestId('markdown-message')).not.toBeInTheDocument();
  });

  it('should render markdown when editorData is missing', () => {
    render(
      <MessageContent
        content={'markdown-content'}
        createdAt={Date.now()}
        id={'msg-2'}
        role={'user'}
        updatedAt={Date.now()}
      />,
    );

    expect(screen.getByTestId('markdown-message')).toBeInTheDocument();
    expect(screen.queryByTestId('rich-message')).not.toBeInTheDocument();
  });

  it('should render the audio viewer when audioList has items', () => {
    render(
      <MessageContent
        audioList={[{ alt: 'audio.mp3', id: 'a1', url: 'https://example.com/a.mp3' }]}
        content={''}
        createdAt={Date.now()}
        id={'msg-3'}
        role={'user'}
        updatedAt={Date.now()}
      />,
    );

    expect(screen.getByTestId('audio-viewer')).toHaveTextContent('1');
    expect(screen.getByTestId('audio-viewer')).toHaveAttribute('data-message-id', 'msg-3');
  });

  it('should render code context selections in the user message body', () => {
    render(
      <MessageContent
        content={'What does this selected code do?'}
        createdAt={Date.now()}
        id={'msg-4'}
        role={'user'}
        updatedAt={Date.now()}
        metadata={{
          contextSelections: [
            {
              content: 'const answer = 42;',
              filePath: 'src/example.ts',
              id: 'selection-1',
              lineRange: { endLine: 7, startLine: 7 },
              source: 'code',
            },
          ],
        }}
      />,
    );

    expect(screen.getByText('src/example.ts:7-7')).toBeInTheDocument();
    expect(screen.getByText('const answer = 42;')).toBeInTheDocument();
    expect(screen.getByText('What does this selected code do?')).toBeInTheDocument();
  });
});
