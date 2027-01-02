/**
 * Whether a bubble's content is one line of text. The content box is compared with
 * 2.4× the font size: one line at any line height the bubble uses (1.5–1.8) stays
 * under it and two lines never do, so the bubble keeps its shape while a line grows.
 */
export const isSingleLineContent = ({
  contentHeight,
  fontSize,
}: {
  contentHeight: number;
  fontSize: number;
}) => contentHeight > 0 && fontSize > 0 && contentHeight <= fontSize * 2.4;
