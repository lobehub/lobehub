import {
  definePptxPlugin,
  type PptxAsyncEditorAccess,
  type PptxAsyncEditorApi,
  type PptxPluginSelection,
} from '@betteroffice/pptx-react';
import { toast } from '@lobehub/ui';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

type Access = PptxAsyncEditorAccess;
type EditStep = Parameters<Access['applyEdits']>[0]['steps'][number];
type StepOf<T extends EditStep['op']> = Extract<EditStep, { op: T }>;
type LineGeometry = NonNullable<Parameters<Access['addLine']>[1]['geometry']>;

export type PageBackground = StepOf<'setSlideBackground'>['background'];
export type TextPatch = StepOf<'formatText'>['patch'];
export type LineDash = NonNullable<StepOf<'setShapeStroke'>['stroke']['dash']>;

export interface DeckActions {
  addLine: (geometry: LineGeometry, arrow: boolean) => void;
  /** Whether there is a page to act on. */
  enabled: boolean;
  formatText: (patch: TextPatch) => void;
  setBackground: (background: PageBackground) => void;
  setDash: (dash: LineDash) => void;
  setLayout: (layoutPartPath: string) => void;
}

const DEFAULT_LINE_COLOR = '#808080';

/** What the kernel's toolbar commands leave out, done on the current page and selection. */
export const useDeckActions = (api?: PptxAsyncEditorApi) => {
  const { t } = useTranslation('slides');
  const [selection, setSelection] = useState<PptxPluginSelection>(null);

  // The kernel tells its selection to plugins only.
  const plugins = useMemo(
    () => [
      definePptxPlugin({
        createState: () => null,
        id: 'lobe-selection',
        initialize: ({ snapshot }) => setSelection(snapshot.selection),
        onEvent: ({ snapshot }) => setSelection(snapshot.selection),
      }),
    ],
    [],
  );

  const run = useCallback(
    async (action: (access: Access) => Promise<unknown>) => {
      if (!api) return;
      try {
        await api.flushPendingInput();
        await action(await api.handleAsync());
      } catch (error) {
        console.error('[slides] action:', error);
        toast.error(t('error.action'));
      }
    },
    [api, t],
  );

  const apply = useCallback(
    (access: Access, step: EditStep) =>
      access.version().then(async (expectVersion) => {
        const result = await access.applyEdits({ expectVersion, steps: [step] });
        if (!result.ok) throw new Error(JSON.stringify(result));
      }),
    [],
  );

  const actions = useMemo((): DeckActions => {
    const slideId = selection?.slideId;
    const target = selection?.target;
    const shapeId = target && target.kind !== 'slide' ? target.shapeId : undefined;

    return {
      addLine: (geometry, arrow) =>
        void run(async (access) => {
          if (!slideId) return;
          const { heightEmu, widthEmu } = await access.snapshot();
          const y = heightEmu / 2;
          // A bent or curved line needs some height to show its shape.
          const rise = geometry === 'straightConnector1' ? 0 : heightEmu / 10;
          await access.addLine(slideId, {
            from: { x: Math.round(widthEmu * 0.35), y: Math.round(y - rise) },
            geometry,
            stroke: {
              color: DEFAULT_LINE_COLOR,
              widthPt: 2,
              ...(arrow ? { tailEnd: { type: 'triangle' as const } } : {}),
            },
            to: { x: Math.round(widthEmu * 0.65), y: Math.round(y + rise) },
          });
        }),
      enabled: !!api && !!slideId,
      formatText: (patch) =>
        void run(async (access) => {
          if (!slideId || !target || target.kind === 'slide') return;
          let range = target.kind === 'text' ? target : undefined;
          if (!range || range.anchor === range.focus) {
            const { slides } = await access.snapshot();
            const story = slides
              .find((slide) => slide.id === slideId)
              ?.shapes.find((shape) => shape.id === target.shapeId)?.textStories[0];
            if (!story) return;
            range = {
              anchor: 0,
              // The last position belongs to the paragraph end, not to text.
              focus: Math.max(0, story.length - 1),
              kind: 'text',
              shapeId: target.shapeId,
              storyId: story.id,
            };
          }
          await apply(access, {
            op: 'formatText',
            patch,
            target: {
              end: Math.max(range.anchor, range.focus),
              kind: 'range',
              shapeId: range.shapeId,
              slideId,
              start: Math.min(range.anchor, range.focus),
              storyId: range.storyId,
            },
          });
        }),
      setBackground: (background) =>
        void run(async (access) => {
          if (slideId) {
            await apply(access, { background, op: 'setSlideBackground', target: { slideId } });
          }
        }),
      setDash: (dash) =>
        void run(async (access) => {
          if (!slideId || !shapeId) return;
          await apply(access, {
            op: 'setShapeStroke',
            stroke: { dash },
            target: { shapeId, slideId },
          });
        }),
      setLayout: (layoutPartPath) =>
        void run(async (access) => {
          if (slideId) await access.setSlideLayout(slideId, layoutPartPath);
        }),
    };
  }, [api, apply, run, selection]);

  return { actions, plugins };
};
