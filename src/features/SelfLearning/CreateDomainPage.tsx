'use client';

import {
  ActionIcon,
  Button,
  Divider,
  Flexbox,
  Icon,
  Input,
  Popover,
  Spin,
  Text,
  TextArea,
  textStyles,
  toast,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  AnchorIcon,
  ArrowLeftIcon,
  LayersIcon,
  PlusIcon,
  RefreshCwIcon,
  SparklesIcon,
  Trash2Icon,
} from 'lucide-react';
import { type KeyboardEvent, memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import urlJoin from 'url-join';

import GeneratingBorder from '@/components/GeneratingBorder';
import AgentBreadcrumb from '@/features/AgentBreadcrumb';
import { useResolvedAgentRouteId } from '@/features/AgentRoute/useResolvedAgentRouteId';
import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import type { ExpertiseDomainDraft } from '@/services/expertise';
import { expertiseService } from '@/services/expertise';
import { useAgentStore } from '@/store/agent';
import { expertiseActions } from '@/store/expertise';
import { shinyTextStyles } from '@/styles';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import { type AdjustmentTarget, mergeAdjustedBlock } from './createDomainAdjustment';
import { useCreateDomainDraft } from './useCreateDomainDraft';

const GENERATION_ESTIMATE_SECONDS = 90;

const emptyAdjustments: Record<AdjustmentTarget, string> = {
  canonEntries: '',
  domainFilter: '',
  layers: '',
  outOfScope: '',
  rationale: '',
};

const generationRoll = stylex.keyframes({
  '0%, 20%': { transform: 'translateY(0)' },
  '25%, 45%': { transform: 'translateY(-22px)' },
  '50%, 70%': { transform: 'translateY(-44px)' },
  '75%, 95%': { transform: 'translateY(-66px)' },
  '100%': { transform: 'translateY(-88px)' },
});

const styles = stylex.create({
  body: {
    overflowY: 'auto',
    display: 'flex',
  },
  content: {
    width: '100%',
    maxWidth: '960px',
    paddingBlockStart: densityTokens['--lobe-density-card-padding'],
    paddingBlockEnd: '96px',
  },
  footer: {
    position: 'sticky',
    zIndex: 2,
    insetBlockEnd: 0,

    paddingBlock: densityTokens['--lobe-density-content-gap'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,

    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  head: {
    paddingBlockEnd: '24px',
  },
  generatingStatus: {
    minHeight: '36px',
    paddingBlock: '6px',
    color: cssVar.colorTextSecondary,
  },
  generatingTextItem: {
    display: 'flex',
    alignItems: 'center',

    height: '22px',

    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 500,
    lineHeight: '22px',
    whiteSpace: 'nowrap',
  },
  generatingTextTrack: {
    animationName: { 'default': generationRoll, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: { 'default': '16s', '@media (prefers-reduced-motion: reduce)': '0s' },
    animationTimingFunction: {
      'default': 'cubic-bezier(0.4, 0, 0.2, 1)',
      '@media (prefers-reduced-motion: reduce)': 'ease',
    },
    animationIterationCount: {
      'default': 'infinite',
      '@media (prefers-reduced-motion: reduce)': 1,
    },
  },
  generatingTextViewport: {
    overflow: 'hidden',
    height: '22px',
  },
  itemRow: {
    display: 'grid',
    gridTemplateColumns: '32px minmax(0, 1fr) 28px',
    gap: '8px',
    alignItems: 'start',

    paddingBlock: '8px',
    // `border-block-end: none` on the last row resets the whole edge, not only its style.
    borderBlockEndWidth: { 'default': '1px', ':last-child': 'medium' },
    borderBlockEndStyle: { 'default': 'solid', ':last-child': 'none' },
    borderBlockEndColor: { 'default': cssVar.colorBorderSecondary, ':last-child': 'currentcolor' },
  },
  reviewSection: {
    paddingBlockStart: { 'default': '20px', ':first-child': 0 },
    paddingBlockEnd: { 'default': '20px', ':first-child': '4px' },
  },
  rationale: {
    margin: 0,
    paddingInline: 0,

    fontSize: densityTokens['--lobe-density-page-title-font-size'],
    lineHeight: 1.75,
    color: cssVar.colorText,
  },
  seq: {
    paddingBlockStart: '8px',
    fontSize: densityTokens['--lobe-density-font-size'],
    color: cssVar.colorTextTertiary,
  },
  title: {
    boxSizing: 'border-box',
    width: '100%',
    paddingBlockStart: '4px',
    paddingBlockEnd: '8px',
    paddingInlineEnd: 0,
    borderWidth: 'medium',
    borderStyle: 'none',
    borderColor: 'currentcolor',

    fontFamily: 'inherit',
    fontSize: '28px',
    fontWeight: 600,
    lineHeight: 1.4,
    color: 'inherit',

    backgroundColor: 'transparent',
    backgroundImage: 'none',
    outline: 'none',
  },
  titleStatic: {
    paddingBlockStart: '4px',
    paddingBlockEnd: '8px',

    fontSize: '28px',
    fontWeight: 600,
    lineHeight: 1.4,
    color: cssVar.colorText,
  },
});

export const formatRemainingTime = (seconds: number) => {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${rest.toString().padStart(2, '0')}`;
};

const slugify = (s: string, fallback: string) =>
  s
    .trim()
    .toLowerCase()
    .replaceAll(/[^\da-z]+/g, '-')
    .replaceAll(/^-|-$/g, '') || fallback;

/**
 * 两步建域，交互对齐 createGoal：① 一段话说清方向 → ② 检查它读出来的锚。
 *
 * 锚不只是名字和过滤器：分层决定经验挂在哪一层、经典依据决定「覆盖」意味着什么。
 * 这两样在落库前必须让人看见并能改 —— 所以 step 2 把整个锚候选摊开。
 */
const CreateDomainPage = memo(() => {
  const { t } = useTranslation('selfLearning');
  const navigate = useWorkspaceAwareNavigate();
  const { aid } = useParams<{ aid?: string }>();
  const activeAgentId = useAgentStore((s) => s.activeAgentId);
  const { agentId: routeAgentId } = useResolvedAgentRouteId(aid);
  const agentId = routeAgentId || activeAgentId;
  const { brief, clearDraft, draft, setBrief, setDraft, setStep, step, storageKey } =
    useCreateDomainDraft(agentId);
  const [creating, setCreating] = useState(false);
  const [adjustments, setAdjustments] = useState(emptyAdjustments);
  const [openAdjustment, setOpenAdjustment] = useState<AdjustmentTarget>();
  const [refiningTarget, setRefiningTarget] = useState<AdjustmentTarget>();
  const [remainingSeconds, setRemainingSeconds] = useState(GENERATION_ESTIMATE_SECONDS);

  useEffect(() => {
    if (step !== 'preparing' && !refiningTarget) return;
    setRemainingSeconds(GENERATION_ESTIMATE_SECONDS);
    const timer = window.setInterval(
      () => setRemainingSeconds((value) => Math.max(0, value - 1)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [refiningTarget, step]);

  useEffect(() => {
    const preventLoss = (event: BeforeUnloadEvent) => {
      if (!brief.trim()) return;
      event.preventDefault();
    };
    window.addEventListener('beforeunload', preventLoss);
    return () => window.removeEventListener('beforeunload', preventLoss);
  }, [brief]);

  const generate = useCallback(async () => {
    if (!agentId || !brief.trim()) return;
    setStep('preparing');
    try {
      setDraft(await expertiseService.draftDomain({ agentId, brief: brief.trim() }));
      setStep('review');
    } catch {
      toast.error(t('create.failed'));
      setStep(draft ? 'review' : 'describe');
    }
  }, [agentId, brief, draft, setDraft, setStep, t]);

  const refine = useCallback(
    async (target: AdjustmentTarget) => {
      const adjustment = adjustments[target].trim();
      if (!agentId || !brief.trim() || !draft || !adjustment) return;
      setRefiningTarget(target);
      try {
        const adjusted = await expertiseService.draftDomain({
          adjustment,
          agentId,
          brief: brief.trim(),
          currentDraft: draft,
        });
        setDraft((current) => (current ? mergeAdjustedBlock(current, adjusted, target) : current));
        setAdjustments((current) => ({ ...current, [target]: '' }));
        setOpenAdjustment(undefined);
      } catch {
        toast.error(t('create.adjust.failed'));
      } finally {
        setRefiningTarget(undefined);
      }
    },
    [adjustments, agentId, brief, draft, setDraft, t],
  );

  const canCreate = !!draft && !!draft.title.trim() && !!draft.domainFilter.trim() && !creating;

  const create = useCallback(async () => {
    if (!agentId || !draft || !canCreate) return;
    setCreating(true);
    try {
      const id = await expertiseService.createDomain({
        ...draft,
        agentId,
        brief: brief.trim(),
        canonEntries: draft.canonEntries.filter((c) => c.title.trim()),
        domainFilter: draft.domainFilter.trim(),
        layers: draft.layers.filter((l) => l.title.trim()),
        outOfScope: draft.outOfScope?.trim() || null,
        rationale: draft.rationale?.trim() || null,
        title: draft.title.trim(),
      });
      if (storageKey) localStorage.removeItem(storageKey);
      // The portrait the page opens on may be a local copy from before this direction existed.
      void expertiseActions.refreshOverview(agentId);
      navigate(urlJoin('/agent', agentId, 'self-evolving', id));
    } catch {
      toast.error(t('create.failed'));
    } finally {
      setCreating(false);
    }
  }, [agentId, brief, canCreate, draft, navigate, storageKey, t]);

  const primaryRef = useRef<() => void>(undefined);
  primaryRef.current = step === 'describe' ? generate : step === 'review' ? create : undefined;
  const onKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.stopPropagation();
      void primaryRef.current?.();
    }
  }, []);
  const onAdjustmentKeyDown = useCallback(
    (target: AdjustmentTarget, e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key !== 'Enter' || (!e.metaKey && !e.ctrlKey)) return;
      e.preventDefault();
      e.stopPropagation();
      void refine(target);
    },
    [refine],
  );

  const renderAdjustmentContent = (target: AdjustmentTarget) => {
    const isRefining = refiningTarget === target;

    return (
      <Flexbox gap={8} onKeyDown={(e) => onAdjustmentKeyDown(target, e)}>
        <TextArea
          autoFocus
          autoSize={{ maxRows: 5, minRows: 2 }}
          disabled={isRefining}
          placeholder={t(`create.adjust.placeholder.${target}`)}
          value={adjustments[target]}
          variant={'filled'}
          onChange={(e) => setAdjustments((current) => ({ ...current, [target]: e.target.value }))}
        />
        <Flexbox horizontal justify={'end'}>
          <Button
            disabled={!adjustments[target].trim() || isRefining}
            icon={RefreshCwIcon}
            loading={isRefining}
            onClick={() => void refine(target)}
          >
            {isRefining ? t('create.adjust.adjusting') : t('create.adjust.action')}
          </Button>
        </Flexbox>
        {isRefining && (
          <Text fontSize={12} type={'secondary'}>
            {remainingSeconds > 0
              ? t('create.adjust.generatingCountdown', {
                  time: formatRemainingTime(remainingSeconds),
                })
              : t('create.generatingAlmostDone')}
          </Text>
        )}
      </Flexbox>
    );
  };

  const renderAdjustmentButton = (target: AdjustmentTarget) => {
    const isOpen = openAdjustment === target;
    const isRefining = refiningTarget === target;

    return (
      <Popover
        content={renderAdjustmentContent(target)}
        open={isOpen}
        placement={'bottomRight'}
        styles={{ content: { padding: 12, width: 'min(520px, calc(100vw - 32px))' } }}
        trigger={'click'}
        onOpenChange={(open) => setOpenAdjustment(open ? target : undefined)}
      >
        <Button
          aria-expanded={isOpen}
          aria-haspopup={'dialog'}
          disabled={!!refiningTarget && !isRefining}
          icon={SparklesIcon}
          size={'small'}
          variant={'ghost'}
        >
          {t('create.adjust.blockAction')}
        </Button>
      </Popover>
    );
  };

  const patch = (p: Partial<ExpertiseDomainDraft>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const overviewPath = agentId ? urlJoin('/agent', agentId, 'self-evolving') : '/';
  const returnToOverview = () => {
    clearDraft();
    setAdjustments(emptyAdjustments);
    setOpenAdjustment(undefined);
    setRefiningTarget(undefined);
    navigate(overviewPath);
  };
  const generatingMessages = [
    t('create.generating'),
    t('create.generatingScope'),
    t('create.generatingCanon'),
    t('create.generatingLayers'),
    t('create.generating'),
  ];

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader
        styles={{ left: { paddingInlineStart: 24 } }}
        left={
          agentId ? (
            <AgentBreadcrumb
              agentId={agentId}
              extraItems={[t('create.modalTitle')]}
              title={<Link to={overviewPath}>{t('title')}</Link>}
            />
          ) : null
        }
      />
      <Flexbox className={stylex.props(styles.body).className} flex={1} width={'100%'}>
        <WideScreenContainer minWidth={960}>
          <Flexbox className={stylex.props(styles.content).className} onKeyDown={onKeyDown}>
            <Flexbox horizontal className={stylex.props(styles.head).className}>
              <Flexbox flex={1} gap={6}>
                {step === 'review' && (
                  <Flexbox horizontal>
                    <Button
                      icon={ArrowLeftIcon}
                      size={'small'}
                      variant={'ghost'}
                      onClick={returnToOverview}
                    >
                      {t('create.back')}
                    </Button>
                  </Flexbox>
                )}
                {step === 'review' && draft ? (
                  <input
                    maxLength={80}
                    placeholder={t('create.field.title')}
                    value={draft.title}
                    onChange={(e) => patch({ title: e.target.value })}
                    {...stylex.props(styles.title)}
                  />
                ) : (
                  <div {...stylex.props(styles.titleStatic)}>{t('create.modalTitle')}</div>
                )}
                {step !== 'review' && (
                  <>
                    <Text fontSize={12} type={'secondary'}>
                      {t('create.briefHelp')}
                    </Text>
                    <GeneratingBorder generating={step === 'preparing'}>
                      <TextArea
                        autoFocus
                        autoSize={{ maxRows: 10, minRows: 5 }}
                        disabled={step === 'preparing'}
                        placeholder={t('create.briefPlaceholder')}
                        value={brief}
                        variant={step === 'preparing' ? 'borderless' : 'outlined'}
                        onChange={(e) => setBrief(e.target.value)}
                      />
                    </GeneratingBorder>
                    {step === 'preparing' ? (
                      <Flexbox
                        horizontal
                        align={'center'}
                        className={stylex.props(styles.generatingStatus).className}
                        gap={10}
                        justify={'space-between'}
                      >
                        <Flexbox horizontal align={'center'} gap={8}>
                          <Spin size="small" variant="network" />
                          <div
                            aria-label={t('create.generating')}
                            role={'status'}
                            {...stylex.props(styles.generatingTextViewport)}
                          >
                            <div aria-hidden {...stylex.props(styles.generatingTextTrack)}>
                              {generatingMessages.map((message, index) => (
                                <div
                                  key={index}
                                  {...sx(
                                    styles.generatingTextItem,
                                    shinyTextStyles.shinyText,
                                    textStyles.shiny,
                                  )}
                                >
                                  {message}
                                </div>
                              ))}
                            </div>
                          </div>
                        </Flexbox>
                        <Text fontSize={12} type={'secondary'}>
                          {remainingSeconds > 0
                            ? t('create.generatingCountdown', {
                                time: formatRemainingTime(remainingSeconds),
                              })
                            : t('create.generatingAlmostDone')}
                        </Text>
                      </Flexbox>
                    ) : (
                      <Flexbox horizontal align={'center'} justify={'end'}>
                        <Button
                          disabled={!brief.trim()}
                          icon={SparklesIcon}
                          variant={'primary'}
                          onClick={() => void generate()}
                        >
                          {t('create.generate')}
                        </Button>
                      </Flexbox>
                    )}
                  </>
                )}
              </Flexbox>
            </Flexbox>

            {step === 'review' && draft && (
              <Flexbox className={stylex.props(styles.body).className}>
                <Flexbox className={stylex.props(styles.reviewSection).className} gap={10}>
                  <Text fontSize={13} weight={600}>
                    {t('create.field.brief')}
                  </Text>
                  <TextArea
                    autoSize={{ maxRows: 8, minRows: 3 }}
                    value={brief}
                    variant={'filled'}
                    onChange={(e) => setBrief(e.target.value)}
                  />
                  <Flexbox horizontal justify={'end'} style={{ paddingBlockEnd: 8 }}>
                    <Button
                      disabled={!brief.trim() || !!refiningTarget}
                      icon={RefreshCwIcon}
                      size={'small'}
                      onClick={() => void generate()}
                    >
                      {t('create.regenerate')}
                    </Button>
                  </Flexbox>
                </Flexbox>
                <Divider />
                <Flexbox className={stylex.props(styles.reviewSection).className} gap={12}>
                  <Flexbox horizontal align={'flex-start'} gap={8} justify={'space-between'}>
                    <Text fontSize={14} type={'secondary'}>
                      {t('create.reviewHelp')}
                    </Text>
                    <Flexbox flex={'none'}>{renderAdjustmentButton('rationale')}</Flexbox>
                  </Flexbox>
                  <TextArea
                    autoSize={{ maxRows: 8, minRows: 2 }}
                    className={stylex.props(styles.rationale).className}
                    // An in-flight adjustment answers from the draft as it was when the
                    // request left, so edits made meanwhile would be silently overwritten
                    // when the response merges back.
                    disabled={refiningTarget === 'rationale'}
                    placeholder={t('create.field.rationalePlaceholder')}
                    value={draft.rationale ?? ''}
                    variant={'borderless'}
                    onChange={(e) => patch({ rationale: e.target.value })}
                  />
                </Flexbox>

                <Flexbox className={stylex.props(styles.reviewSection).className} gap={10}>
                  <Flexbox horizontal align={'center'} justify={'space-between'}>
                    <Text fontSize={13} weight={600}>
                      {t('create.field.domainFilter')}
                    </Text>
                    {renderAdjustmentButton('domainFilter')}
                  </Flexbox>
                  <TextArea
                    autoSize={{ maxRows: 6, minRows: 2 }}
                    value={draft.domainFilter}
                    variant={'filled'}
                    onChange={(e) => patch({ domainFilter: e.target.value })}
                  />
                </Flexbox>
                <Flexbox className={stylex.props(styles.reviewSection).className} gap={10}>
                  <Flexbox horizontal align={'center'} justify={'space-between'}>
                    <Text fontSize={13} weight={600}>
                      {t('create.field.outOfScope')}
                    </Text>
                    {renderAdjustmentButton('outOfScope')}
                  </Flexbox>
                  <TextArea
                    autoSize={{ maxRows: 5, minRows: 2 }}
                    placeholder={t('create.field.outOfScopePlaceholder')}
                    value={draft.outOfScope ?? ''}
                    variant={'filled'}
                    onChange={(e) => patch({ outOfScope: e.target.value })}
                  />
                </Flexbox>

                <Flexbox className={stylex.props(styles.reviewSection).className} gap={10}>
                  <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
                    <Flexbox horizontal align={'center'} gap={8} style={{ fontSize: 13 }}>
                      <Icon color={cssVar.colorTextTertiary} icon={AnchorIcon} />
                      <Text fontSize={13} weight={600}>
                        {t('create.anchor.canon')}
                      </Text>
                      <Text fontSize={12} type={'secondary'}>
                        {t('create.anchor.canonHint')}
                      </Text>
                    </Flexbox>
                    <Flexbox horizontal align={'center'} gap={4}>
                      {renderAdjustmentButton('canonEntries')}
                      <Button
                        icon={PlusIcon}
                        size={'small'}
                        variant={'ghost'}
                        onClick={() =>
                          patch({
                            canonEntries: [
                              ...draft.canonEntries,
                              {
                                key: `canon-${draft.canonEntries.length + 1}`,
                                source: '',
                                statement: '',
                                title: '',
                              },
                            ],
                          })
                        }
                      >
                        {t('create.anchor.addCanon')}
                      </Button>
                    </Flexbox>
                  </Flexbox>
                  {draft.canonEntries.length === 0 && (
                    <Text fontSize={12} type={'secondary'}>
                      {t('create.anchor.noCanon')}
                    </Text>
                  )}
                  {draft.canonEntries.map((entry, i) => (
                    <div key={i} {...stylex.props(styles.itemRow)}>
                      <span {...stylex.props(styles.seq)}>E{i + 1}</span>
                      <Flexbox gap={4}>
                        <Flexbox horizontal gap={8}>
                          <Input
                            placeholder={t('create.anchor.canonTitle')}
                            style={{ flex: 1 }}
                            value={entry.title}
                            variant={'filled'}
                            onChange={(e) =>
                              patch({
                                canonEntries: draft.canonEntries.map((c, j) =>
                                  j === i
                                    ? {
                                        ...c,
                                        key: slugify(e.target.value, c.key),
                                        title: e.target.value,
                                      }
                                    : c,
                                ),
                              })
                            }
                          />
                          <Input
                            placeholder={t('create.anchor.canonSource')}
                            style={{ flex: 1 }}
                            value={entry.source}
                            variant={'filled'}
                            onChange={(e) =>
                              patch({
                                canonEntries: draft.canonEntries.map((c, j) =>
                                  j === i ? { ...c, source: e.target.value } : c,
                                ),
                              })
                            }
                          />
                        </Flexbox>
                        <TextArea
                          autoSize={{ maxRows: 4, minRows: 1 }}
                          placeholder={t('create.anchor.canonStatement')}
                          value={entry.statement}
                          variant={'borderless'}
                          onChange={(e) =>
                            patch({
                              canonEntries: draft.canonEntries.map((c, j) =>
                                j === i ? { ...c, statement: e.target.value } : c,
                              ),
                            })
                          }
                        />
                      </Flexbox>
                      <ActionIcon
                        icon={Trash2Icon}
                        size={'small'}
                        onClick={() =>
                          patch({ canonEntries: draft.canonEntries.filter((_, j) => j !== i) })
                        }
                      />
                    </div>
                  ))}
                </Flexbox>
                <Flexbox className={stylex.props(styles.reviewSection).className} gap={10}>
                  <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
                    <Flexbox horizontal align={'center'} gap={8} style={{ fontSize: 13 }}>
                      <Icon color={cssVar.colorTextTertiary} icon={LayersIcon} />
                      <Text fontSize={13} weight={600}>
                        {t('create.anchor.layers')}
                      </Text>
                      <Text fontSize={12} type={'secondary'}>
                        {draft.layerSource === 'canonical' && draft.layerCanonRef
                          ? t('create.anchor.layersFrom', { ref: draft.layerCanonRef })
                          : t('create.anchor.layersInvented')}
                      </Text>
                    </Flexbox>
                    <Flexbox horizontal align={'center'} gap={4}>
                      {renderAdjustmentButton('layers')}
                      <Button
                        icon={PlusIcon}
                        size={'small'}
                        variant={'ghost'}
                        onClick={() =>
                          patch({
                            layers: [
                              ...draft.layers,
                              {
                                description: null,
                                key: `layer-${draft.layers.length + 1}`,
                                title: '',
                              },
                            ],
                          })
                        }
                      >
                        {t('create.anchor.addLayer')}
                      </Button>
                    </Flexbox>
                  </Flexbox>
                  {draft.layers.length === 0 && (
                    <Text fontSize={12} type={'secondary'}>
                      {t('create.anchor.noLayers')}
                    </Text>
                  )}
                  {draft.layers.map((layer, i) => (
                    <div key={i} {...stylex.props(styles.itemRow)}>
                      <span {...stylex.props(styles.seq)}>L{i + 1}</span>
                      <Flexbox gap={4}>
                        <Input
                          placeholder={t('create.anchor.layerTitle')}
                          value={layer.title}
                          variant={'filled'}
                          onChange={(e) =>
                            patch({
                              layers: draft.layers.map((l, j) =>
                                j === i
                                  ? {
                                      ...l,
                                      key: slugify(e.target.value, l.key),
                                      title: e.target.value,
                                    }
                                  : l,
                              ),
                            })
                          }
                        />
                        <Input
                          placeholder={t('create.anchor.layerDesc')}
                          value={layer.description ?? ''}
                          variant={'borderless'}
                          onChange={(e) =>
                            patch({
                              layers: draft.layers.map((l, j) =>
                                j === i ? { ...l, description: e.target.value } : l,
                              ),
                            })
                          }
                        />
                      </Flexbox>
                      <ActionIcon
                        icon={Trash2Icon}
                        size={'small'}
                        onClick={() => patch({ layers: draft.layers.filter((_, j) => j !== i) })}
                      />
                    </div>
                  ))}
                </Flexbox>
              </Flexbox>
            )}

            {step === 'review' && (
              <Flexbox
                horizontal
                align={'center'}
                className={stylex.props(styles.footer).className}
                justify={'end'}
              >
                <Flexbox horizontal align={'center'} gap={4}>
                  <Button
                    disabled={!!refiningTarget || !canCreate}
                    loading={creating}
                    variant={'primary'}
                    onClick={() => void primaryRef.current?.()}
                  >
                    {t('create.confirm')}
                  </Button>
                </Flexbox>
              </Flexbox>
            )}
          </Flexbox>
        </WideScreenContainer>
      </Flexbox>
    </Flexbox>
  );
});

CreateDomainPage.displayName = 'CreateDomainPage';

export default CreateDomainPage;
