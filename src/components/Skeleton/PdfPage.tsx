'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { sx } from '@/styles/sx';

import Sketch, { SketchBlock, SketchPart, useSketchShift } from './Sketch';

/** The widest a PDF page is drawn, shared by the viewers so the sheet lands where the page does. */
export const PDF_PAGE_MAX_WIDTH = 1200;

const PARAGRAPHS = [
  ['100%', '96%', '98%', '64%'],
  ['97%', '100%', '93%', '99%', '48%'],
  ['100%', '95%', '72%'],
];

const styles = stylex.create({
  frame: {
    overflow: 'hidden',
    width: '100%',
    height: '100%',
    minHeight: 0,
    // The viewer's own insets, so the sheet does not move when the page takes over.
    paddingInline: '16px',
    backgroundColor: cssVar.colorBgLayout,
  },
  sheet: {
    boxSizing: 'border-box',
    flexShrink: 0,
    overflow: 'hidden',
    width: `min(100%, ${PDF_PAGE_MAX_WIDTH}px)`,
    aspectRatio: '1 / 1.414',
    // Relative to the width, like the margins of the page it stands for.
    padding: '9%',
    borderRadius: '4px',
    backgroundColor: cssVar.colorBgElevated,
    boxShadow: cssVar.boxShadowTertiary,
  },
});

interface PdfSheetSkeletonProps {
  /** A bare sheet: enough for the pages below the first one. */
  blank?: boolean;
}

/** One sheet of paper with a title and paragraphs, in the place and size of a PDF page. */
export const PdfSheetSkeleton = ({ blank }: PdfSheetSkeletonProps) => (
  <div aria-busy {...sx(styles.sheet, useSketchShift())}>
    {!blank && (
      <Flexbox gap={36}>
        <SketchPart gap={14} step={0}>
          <SketchBlock height={26} width={'52%'} />
          <SketchBlock height={12} width={'30%'} />
        </SketchPart>
        {PARAGRAPHS.map((lines, index) => (
          <SketchPart gap={14} key={index} step={index + 1}>
            {lines.map((line) => (
              <SketchBlock height={12} key={line} width={line} />
            ))}
          </SketchPart>
        ))}
      </Flexbox>
    )}
  </div>
);

/**
 * The PDF viewer while its renderer or the file is still on the way. Free of react-pdf, so it can
 * paint before that chunk is in.
 */
const PdfPageSkeleton = () => (
  <Sketch>
    <Flexbox align={'center'} {...stylex.props(styles.frame)}>
      <PdfSheetSkeleton />
    </Flexbox>
  </Sketch>
);

export default PdfPageSkeleton;
