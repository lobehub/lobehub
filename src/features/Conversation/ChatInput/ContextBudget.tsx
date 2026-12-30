'use client';

import type { TurnContext } from '@lobechat/types';
import { Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useToolStore } from '@/store/tool';
import { toolSelectors } from '@/store/tool/selectors';

import { RequestUsage } from './RequestUsage';
import { inputCapacity } from './turnContext';
import { UsageTile as Tile } from './UsageTile';

const sectionLabels = {
  system: 'turn.context.section.system',
  tools: 'turn.context.section.tools',
  history: 'turn.context.section.history',
  files: 'turn.context.section.files',
  results: 'turn.context.section.results',
  calls: 'turn.context.section.calls',
  reasoning: 'turn.context.section.reasoning',
  references: 'turn.context.section.references',
  signatures: 'turn.context.section.signatures',
  media: 'turn.context.section.media',
  window: 'turn.context.section.window',
  media_tokens: 'turn.context.section.media_tokens',
  dynamic_tools: 'turn.context.section.dynamic_tools',
  uncommitted_tail: 'turn.context.section.uncommitted',
  draft: 'turn.context.draft',
} as const;

/** The same colors as the token details of the chat input, so a source keeps
 * its color wherever its usage is shown. */
const sectionColors: Record<string, string> = {
  system: cssVar.magenta,
  tools: cssVar.geekblue,
  dynamic_tools: cssVar.geekblue,
  history: cssVar.gold,
  files: cssVar.orange,
  results: cssVar.cyan,
  calls: cssVar.cyan,
  reasoning: cssVar.purple,
  draft: cssVar.colorTextDescription,
};
const colorOf = (id: string) => sectionColors[id] ?? cssVar.colorTextQuaternary;

export const number = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });
const share = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);
const percent = (n: number) => (n > 0 && n < 1 ? '<1%' : `${Math.round(n)}%`);

const styles = stylex.create({
  axis: {
    position: 'relative',
    blockSize: 18,
    fontSize: 12,
    color: cssVar.colorTextDescription,
  },
  axisCenter: {
    transform: 'translateX(-50%)',
  },
  axisEnd: {
    insetInlineEnd: 0,
  },
  axisWarning: {
    color: cssVar.colorWarningText,
  },
  axisLabel: {
    position: 'absolute',
    insetBlockStart: 0,
    whiteSpace: 'nowrap',
  },
  empty: {
    padding: 12,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 8,
  },
  marker: {
    position: 'absolute',
    insetBlockStart: -4,
    inlineSize: 2,
    blockSize: 16,
    borderRadius: 1,
    transform: 'translateX(-1px)',
  },
  meter: {
    overflow: 'hidden',
    display: 'flex',
    blockSize: 8,
    borderRadius: 4,
    backgroundColor: cssVar.colorFillSecondary,
  },
  mini: {
    overflow: 'hidden',
    blockSize: 4,
    marginInlineStart: 18,
    borderRadius: 2,
    backgroundColor: cssVar.colorFillTertiary,
  },
  notice: {
    paddingBlock: 8,
    paddingInline: 10,
    borderRadius: 8,
    backgroundColor: cssVar.colorWarningBg,
  },
  reserve: {
    position: 'absolute',
    insetBlock: 0,
    insetInlineEnd: 0,
    backgroundImage: `repeating-linear-gradient(135deg, ${cssVar.colorFillSecondary} 0 3px, transparent 3px 6px)`,
  },
  section: {
    paddingBlockStart: 16,
    borderBlockStartWidth: 1,
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  segment: {
    flex: 'none',
    blockSize: '100%',
    marginInlineEnd: 1.5,
  },
  children: {
    paddingInlineStart: 18,
  },
  // The skills under Skills: a thin line keeps them apart from the providers.
  items: {
    marginInlineStart: 2,
    paddingInlineStart: 12,
    borderInlineStartWidth: 1,
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: cssVar.colorBorderSecondary,
  },
  toggle: {
    cursor: 'pointer',
    display: 'flex',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'space-between',
    inlineSize: '100%',
    padding: 0,
    borderWidth: 0,
    font: 'inherit',
    color: 'inherit',
    textAlign: 'start',
    backgroundColor: 'transparent',
  },
  swatch: {
    flex: 'none',
    inlineSize: 10,
    blockSize: 10,
    borderRadius: 3,
  },
});

const dynamic = stylex.create({
  color: (color: string) => ({ backgroundColor: color }),
  left: (left: string) => ({ insetInlineStart: left }),
  width: (width: string) => ({ inlineSize: width }),
});

export const SectionTitle = ({ children, extra }: { children: string; extra?: string }) => (
  <Flexbox horizontal align={'baseline'} gap={8} justify={'space-between'}>
    <Text weight={600}>{children}</Text>
    {extra && (
      <Text fontSize={12} type={'secondary'}>
        {extra}
      </Text>
    )}
  </Flexbox>
);

/** How much of the window the next request fills, by source, with the
 * compression threshold and the output reserve drawn where they fall. */
export const WindowBar = ({
  value,
  warning = false,
}: {
  value: Pick<TurnContext, 'compressionThreshold' | 'reserved' | 'sections' | 'window'>;
  warning?: boolean;
}) => {
  const { t } = useTranslation('chat');
  const window = value.window;
  const threshold = value.compressionThreshold;
  const marker = warning ? cssVar.colorWarning : cssVar.colorTextQuaternary;
  const at = (n: number) => `${Math.min(100, share(n, window))}%`;
  return (
    <Flexbox gap={6}>
      <div style={{ position: 'relative' }}>
        <div {...stylex.props(styles.meter)}>
          {value.sections
            .filter((section) => section.tokens > 0)
            .map((section) => (
              <div
                key={section.id}
                {...stylex.props(
                  styles.segment,
                  dynamic.color(colorOf(section.id)),
                  dynamic.width(at(section.tokens)),
                )}
              />
            ))}
          {value.reserved > 0 && (
            <div {...stylex.props(styles.reserve, dynamic.width(at(value.reserved)))} />
          )}
        </div>
        {threshold !== undefined && threshold < window && (
          <div
            {...stylex.props(styles.marker, dynamic.color(marker), dynamic.left(at(threshold)))}
          />
        )}
      </div>
      <div {...stylex.props(styles.axis)}>
        {threshold !== undefined && threshold < window && (
          <span
            {...stylex.props(
              styles.axisLabel,
              styles.axisCenter,
              warning && styles.axisWarning,
              dynamic.left(at(threshold)),
            )}
          >
            {t('turn.context.threshold', { amount: number(threshold) })}
          </span>
        )}
        {value.reserved > 0 && (
          <span {...stylex.props(styles.axisLabel, styles.axisEnd)}>
            {t('turn.context.reserved')}
          </span>
        )}
      </div>
    </Flexbox>
  );
};

/** Where the input goes, largest first, each source in its own color. */
type Section = TurnContext['sections'][number];

/** Names of the providers that write the instructions. */
const partLabels = {
  AgentAccountContextInjector: 'turn.context.part.account',
  AgentDocumentSystemAppendInjector: 'turn.context.part.documents',
  AgentIdentityInjector: 'turn.context.part.identity',
  BotPlatformContextInjector: 'turn.context.part.bot',
  ConnectorOwnershipInjector: 'turn.context.part.connectors',
  EvalContextSystemInjector: 'turn.context.part.eval',
  InlineVisualsProvider: 'turn.context.part.visuals',
  ModelInfoProvider: 'turn.context.part.model',
  ProjectInstructionsInjector: 'turn.context.part.project',
  SkillContextProvider: 'turn.context.part.skills',
  SystemRoleInjector: 'turn.context.part.role',
  ToolSystemRoleProvider: 'turn.context.part.tools',
  WorkspaceContextInjector: 'turn.context.part.workspace',
  // Before the first user message.
  AgentBuilderContextInjector: 'turn.context.part.builder',
  AgentDocumentContextInjector: 'turn.context.part.documents',
  AgentManagementContextInjector: 'turn.context.part.management',
  DiscordContextProvider: 'turn.context.part.discord',
  ExpertiseContextInjector: 'turn.context.part.expertise',
  GroupAgentBuilderContextInjector: 'turn.context.part.builder',
  GroupContextInjector: 'turn.context.part.group',
  KnowledgeInjector: 'turn.context.part.knowledge',
  PlanInjector: 'turn.context.part.plan',
  ToolDiscoveryProvider: 'turn.context.part.discovery',
  UserMemoryInjector: 'turn.context.part.memory',
  conversation: 'turn.context.part.conversation',
} as const;

const Amount = ({ section, part }: { part: number; section: Section }) => (
  <Flexbox horizontal align={'baseline'} gap={12} style={{ flex: 'none' }}>
    <Text>
      {section.estimated ? '≈ ' : ''}
      {number(section.tokens)}
    </Text>
    <Text fontSize={12} style={{ minWidth: 34, textAlign: 'end' }} type={'secondary'}>
      {percent(part)}
    </Text>
  </Flexbox>
);

/** A part of a source: its name, its tokens and its share of the source. */
const PartRow = ({
  label,
  part,
  size = 13,
  whole,
}: {
  label: string;
  part: Pick<Section, 'estimated' | 'tokens'>;
  size?: number;
  whole: number;
}) => (
  <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
    <Text ellipsis fontSize={size} type={'secondary'}>
      {label}
    </Text>
    <Flexbox horizontal align={'baseline'} gap={12} style={{ flex: 'none' }}>
      <Text fontSize={size} type={'secondary'}>
        {part.estimated ? '≈ ' : ''}
        {number(part.tokens)}
      </Text>
      <Text fontSize={12} style={{ minWidth: 34, textAlign: 'end' }} type={'secondary'}>
        {percent(share(part.tokens, whole))}
      </Text>
    </Flexbox>
  </Flexbox>
);

/** One source of the input. A source that is split, such as the instructions
 * by provider or the tool definitions by tool, opens to show its parts. */
const SectionRow = ({
  label,
  section,
  total,
}: {
  label: string;
  section: Section;
  total: number;
}) => {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const color = colorOf(section.id);
  const part = share(section.tokens, total);
  const children = section.children?.filter((child) => child.tokens > 0) ?? [];
  const childLabel = (child: Section) => {
    if (child.id === 'other') return t('turn.context.other');
    if (section.id === 'tools') {
      const title = toolSelectors.getMetaById(child.id)(useToolStore.getState())?.title;
      return typeof title === 'string' && title ? title : child.label;
    }
    return Object.hasOwn(partLabels, child.id)
      ? t(partLabels[child.id as keyof typeof partLabels])
      : child.label;
  };
  const title = (
    <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
      <div {...stylex.props(styles.swatch, dynamic.color(color))} />
      <Text ellipsis>{label}</Text>
      {children.length > 0 && (
        <Icon color={cssVar.colorTextQuaternary} icon={open ? ChevronDown : ChevronRight} />
      )}
    </Flexbox>
  );
  return (
    <Flexbox gap={6}>
      {children.length > 0 ? (
        <button
          aria-expanded={open}
          type={'button'}
          {...stylex.props(styles.toggle)}
          onClick={() => setOpen((value) => !value)}
        >
          {title}
          <Amount part={part} section={section} />
        </button>
      ) : (
        <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
          {title}
          <Amount part={part} section={section} />
        </Flexbox>
      )}
      <div {...stylex.props(styles.mini)}>
        <div {...stylex.props(styles.segment, dynamic.color(color), dynamic.width(`${part}%`))} />
      </div>
      {open && (
        <Flexbox gap={6} {...stylex.props(styles.children)}>
          {children.map((child) => (
            <Flexbox gap={6} key={child.id}>
              <PartRow label={childLabel(child)} part={child} whole={section.tokens} />
              {child.children?.some((item) => item.tokens > 0) && (
                <Flexbox gap={4} {...stylex.props(styles.items)}>
                  {child.children
                    .filter((item) => item.tokens > 0)
                    .map((item) => (
                      <PartRow
                        key={item.id}
                        label={item.id === 'other' ? t('turn.context.part.listing') : item.label}
                        part={item}
                        size={12}
                        whole={child.tokens}
                      />
                    ))}
                </Flexbox>
              )}
            </Flexbox>
          ))}
        </Flexbox>
      )}
    </Flexbox>
  );
};

/** Where the input goes, largest first, each source in its own color. */
export const Composition = ({
  value,
  note,
}: {
  note?: string;
  value: Pick<TurnContext, 'sections'>;
}) => {
  const { t } = useTranslation('chat');
  const label = (id: string, fallback: string) => {
    const key = Object.hasOwn(sectionLabels, id)
      ? sectionLabels[id as keyof typeof sectionLabels]
      : undefined;
    return key ? t(key) : fallback || t('turn.context.other');
  };
  const sections = value.sections
    .filter((section) => section.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);
  const total = sections.reduce((sum, section) => sum + section.tokens, 0);
  if (!sections.length) return null;
  return (
    <Flexbox gap={10} {...stylex.props(styles.section)}>
      <SectionTitle extra={note}>{t('turn.context.composition')}</SectionTitle>
      {sections.map((section) => (
        <SectionRow
          key={section.id}
          label={label(section.id, section.label)}
          section={section}
          total={total}
        />
      ))}
    </Flexbox>
  );
};

/** The next request: how full the window is, how far compression is, and what
 * fills it. */
export const NextRequest = ({
  value,
  extraDraft = false,
}: {
  value: TurnContext;
  extraDraft?: boolean;
}) => {
  const { t } = useTranslation('chat');
  const label = (id: string) => {
    const key = Object.hasOwn(sectionLabels, id)
      ? sectionLabels[id as keyof typeof sectionLabels]
      : undefined;
    return key ? t(key) : t('turn.context.other');
  };
  const uncertain = !value.window || !!value.unknown?.includes('window');
  const capacity = inputCapacity(value, extraDraft);
  const unknown = t('turn.context.unknown');
  const threshold = value.compressionThreshold;
  const over = !uncertain && value.remaining < 0;
  const warning =
    value.compression === 'may_compress' ||
    (threshold !== undefined &&
      capacity?.beforeCompression !== undefined &&
      capacity.beforeCompression <= threshold * 0.1);
  const hasDraft = value.sections.some(({ id }) => id === 'draft');
  const note = extraDraft
    ? t('turn.context.exclusions')
    : hasDraft
      ? undefined
      : t('turn.context.noDraft');
  return (
    <Flexbox gap={12} style={{ minWidth: 0 }}>
      <Flexbox horizontal align={'center'} gap={6}>
        <Text type={'secondary'}>{t('turn.context.next')}</Text>
        <Text code fontSize={12} type={'secondary'}>
          {t(value.estimated ? 'turn.context.estimated' : 'turn.context.measuredTag')}
        </Text>
      </Flexbox>
      <Flexbox horizontal align={'baseline'} gap={8} justify={'space-between'} wrap={'wrap'}>
        <Flexbox horizontal align={'baseline'} gap={6} wrap={'wrap'}>
          <Text fontSize={28} weight={700}>
            {value.estimated ? '≈ ' : ''}
            {number(value.input)}
          </Text>
          <Text type={'secondary'}>/ {uncertain ? unknown : number(value.window)}</Text>
        </Flexbox>
        {capacity && (
          <Text type={over ? 'danger' : warning ? 'warning' : undefined} weight={600}>
            {capacity.percent === 0 && value.input > 0 ? '<0.1' : number(capacity.percent)}%
          </Text>
        )}
      </Flexbox>
      {!uncertain && <WindowBar value={value} warning={warning} />}
      <Flexbox horizontal gap={8}>
        <Tile
          label={t('turn.context.available')}
          value={capacity ? number(capacity.available) : unknown}
        />
        {!uncertain && threshold !== undefined && (
          <Tile
            label={t('turn.context.toCompression')}
            warning={warning}
            value={
              capacity?.beforeCompression === undefined
                ? unknown
                : number(capacity.beforeCompression)
            }
          />
        )}
        <Tile label={t('turn.context.reserved')} value={number(value.reserved)} />
      </Flexbox>
      {over && (
        <Text type={'danger'}>{t('turn.context.over', { count: Math.abs(value.remaining) })}</Text>
      )}
      {(warning || !!value.pendingActions) && (
        <Flexbox gap={4} {...stylex.props(styles.notice)}>
          {warning && <Text type={'warning'}>{t('turn.context.compression')}</Text>}
          {!!value.pendingActions && (
            <Text type={'warning'}>
              {t('turn.context.pending', { count: value.pendingActions })}
            </Text>
          )}
        </Flexbox>
      )}
      <Composition note={note} value={value} />
      {(!!value.media || !!value.unknown?.length) && (
        <Text fontSize={12} type={'secondary'}>
          {[
            !!value.media && t('turn.context.mediaCount', { amount: number(value.media) }),
            !!value.unknown?.length &&
              t('turn.context.missing', {
                items: [...new Set(value.unknown.map(label))].join(', '),
              }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      )}
    </Flexbox>
  );
};

/** The last request as its provider reported it. */
export const LastRequest = ({ value }: { value?: TurnContext }) => {
  const { t } = useTranslation('chat');
  return (
    <Flexbox gap={10} {...stylex.props(styles.section)}>
      <SectionTitle
        extra={
          value
            ? [
                value.provider + ' · ' + value.model,
                value.sampledAt && new Date(value.sampledAt).toLocaleTimeString(),
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
      >
        {t('turn.context.last')}
      </SectionTitle>
      {value ? (
        <RequestUsage usage={value.usage} />
      ) : (
        <Flexbox gap={4} {...stylex.props(styles.empty)}>
          <Text type={'secondary'}>{t('turn.context.empty')}</Text>
          <Text fontSize={12} type={'secondary'}>
            {t('turn.context.emptyHint')}
          </Text>
        </Flexbox>
      )}
    </Flexbox>
  );
};
