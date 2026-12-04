/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findTextRange, highlightReplySource } from './highlight';

vi.mock('@/features/Portal/TopicComments/messageLocator', () => ({
  highlightMessageWhenScrollSettles: vi.fn(),
}));

const mount = (html: string) => {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  return root;
};

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const runFrames = () => {
  const queue: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    queue.push(callback);
    return queue.length;
  });
  return () => {
    for (let time = 0; queue.length > 0; time += 16) queue.shift()!(time);
  };
};

describe('findTextRange', () => {
  it('finds text split across inline formatting', () => {
    const root = mount('<p>先确认 <strong>P2WSH</strong> 的锁定脚本，再看花费路径。</p>');

    expect(findTextRange(root, 'P2WSH 的锁定脚本')?.toString()).toBe('P2WSH 的锁定脚本');
  });

  it('matches a selection that spans paragraphs despite the line breaks in it', () => {
    const root = mount('<p>第一段结尾。</p><p>第二段开头，接着说。</p>');

    expect(findTextRange(root, '第一段结尾。\n\n第二段开头')?.toString()).toBe(
      '第一段结尾。第二段开头',
    );
  });

  it('returns the first occurrence', () => {
    const root = mount('<p>key path</p><p>key path again</p>');
    const range = findTextRange(root, 'key path');

    expect(range?.startContainer.textContent).toBe('key path');
  });

  it('returns nothing when the text is no longer there', () => {
    const root = mount('<p>edited away</p>');

    expect(findTextRange(root, 'original words')).toBeUndefined();
    expect(findTextRange(root, '   ')).toBeUndefined();
  });
});

describe('highlightReplySource', () => {
  it('brings the quoted sentence into view, not only the top of its message', () => {
    const root = mount(
      '<div data-message-id="msg_1"><div class="message-body"><p>开头一段。</p><p>代价是：搬家的那一刻是全程最危险的窗口。</p></div></div>',
    );
    const quotedBlock = root.querySelectorAll('p')[1];
    const scrollIntoView = vi.fn();
    quotedBlock.scrollIntoView = scrollIntoView;
    const flush = runFrames();

    highlightReplySource('msg_1', '搬家的那一刻是全程最危险的窗口');
    flush();

    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
  });
});
