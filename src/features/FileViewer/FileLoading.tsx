'use client';

import type { ReactNode } from 'react';

import PdfPageSkeleton from '@/components/Skeleton/PdfPage';
import ArticleSketch from '@/components/Skeleton/Sketch/Article';
import CodeSketch from '@/components/Skeleton/Sketch/Code';
import FileSketch from '@/components/Skeleton/Sketch/File';
import PictureSketch from '@/components/Skeleton/Sketch/Picture';
import SheetSketch from '@/components/Skeleton/Sketch/Sheet';
import SlidesSketch from '@/components/Skeleton/Sketch/Slides';
import VideoSketch from '@/components/Skeleton/Sketch/Video';
import WebPageSketch from '@/components/Skeleton/Sketch/WebPage';

import { type FileShape, getFileShape } from './fileShape';

const SKETCHES: Record<FileShape, () => ReactNode> = {
  article: () => <ArticleSketch />,
  code: () => <CodeSketch />,
  file: () => <FileSketch />,
  paper: () => <PdfPageSkeleton />,
  picture: () => <PictureSketch />,
  sheet: () => <SheetSketch />,
  slides: () => <SlidesSketch />,
  video: () => <VideoSketch />,
  webPage: () => <WebPageSketch />,
};

interface FileLoadingProps {
  fileName?: string | null;
  fileType?: string | null;
  path?: string | null;
}

/**
 * What a file shows until it can be read, in the shape of what is coming. One component for the
 * file lookup, the download and the renderer, so the drawing stays put from one to the next.
 */
const FileLoading = (props: FileLoadingProps) => SKETCHES[getFileShape(props)]();

export default FileLoading;
