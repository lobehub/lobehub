import { highlightMessageWhenScrollSettles } from '@/features/Portal/TopicComments/messageLocator';

export const REPLY_SOURCE_HIGHLIGHT = 'lobe-reply-source';

const HIGHLIGHT_DURATION_MS = 1500;
const MAX_WAIT_FRAMES = 240;
const SETTLE_MS = 150;
const POSITION_EPSILON = 0.5;

let sequence = 0;

// Whitespace is ignored on both sides: a selection's text carries line breaks
// between blocks that the rendered text nodes do not.
export const findTextRange = (root: Node, query: string): Range | undefined => {
  const needle = query.replaceAll(/\s+/g, '');
  if (!needle) return;

  const positions: { node: Text; offset: number }[] = [];
  let haystack = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node as Text).data;
    for (let offset = 0; offset < text.length; offset++) {
      if (/\s/.test(text[offset])) continue;
      haystack += text[offset];
      positions.push({ node: node as Text, offset });
    }
  }

  const start = haystack.indexOf(needle);
  if (start < 0) return;

  const first = positions[start];
  const last = positions[start + needle.length - 1];
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  return range;
};

const findMessageElement = (messageId: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-message-id]')).find(
    (element) => element.dataset.messageId === messageId,
  );

const applyHighlight = (messageId: string, element: HTMLElement, text: string) => {
  const range = findTextRange(element.querySelector('.message-body') ?? element, text);
  if (!range || typeof CSS === 'undefined' || !('highlights' in CSS)) {
    highlightMessageWhenScrollSettles(messageId);
    return;
  }

  const current = sequence;
  CSS.highlights.set(REPLY_SOURCE_HIGHLIGHT, new Highlight(range));
  window.setTimeout(() => {
    if (current === sequence) CSS.highlights.delete(REPLY_SOURCE_HIGHLIGHT);
  }, HIGHLIGHT_DURATION_MS);
};

export const highlightReplySource = (messageId: string, text: string) => {
  const current = ++sequence;
  let remainingFrames = MAX_WAIT_FRAMES;
  let lastTop: number | undefined;
  let stableSince: number | undefined;

  const waitForScrollEnd = (timestamp: number) => {
    if (current !== sequence) return;

    const element = findMessageElement(messageId);
    const top = element?.getBoundingClientRect().top;
    if (top !== undefined && lastTop !== undefined && Math.abs(top - lastTop) <= POSITION_EPSILON) {
      stableSince ??= timestamp;
    } else {
      stableSince = undefined;
    }
    lastTop = top;

    if (element && stableSince !== undefined && timestamp - stableSince >= SETTLE_MS) {
      applyHighlight(messageId, element, text);
      return;
    }
    if (remainingFrames-- > 0) requestAnimationFrame(waitForScrollEnd);
  };

  requestAnimationFrame(waitForScrollEnd);
};
