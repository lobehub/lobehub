'use client';

import { AgentRuntimeErrorType } from '@lobechat/types';
import {
  ActionIcon,
  Block,
  Button,
  confirmModal,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  Icon,
  Select,
  Spin,
  Tag,
  Text,
  TextArea,
  toast,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ChevronRight,
  ChevronUp,
  CircleDashed,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash,
} from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  CriterionList,
  CriterionRequiredChip,
  CriterionRow,
  openCriterionEditModal,
} from '@/features/Acceptance/CriterionList';
import { useRubrics } from '@/features/Acceptance/hooks';
import { usePermission } from '@/hooks/usePermission';
import { useSingleton } from '@/hooks/useSingleton';
import { type VerifyCriterionDraft, verifyService } from '@/services/verify';
import { useTaskStore } from '@/store/task';
import { taskDetailSelectors } from '@/store/task/selectors';
import { densityTokens } from '@/styles/density.stylex';

import { resolveTaskAcceptanceGoal } from './resolveTaskAcceptanceGoal';
import TaskSectionHeader from './TaskSectionHeader';

const SAVE_DEBOUNCE_MS = 600;

const styles = stylex.create({
  collapsedRequirement: {
    /* full requirement, wrapping to as many lines as it needs — readable at a glance.
       Inset past the trigger icon so it reads flat under the title, not as a clickable row. */
    paddingInlineStart: '32px',
    paddingInlineEnd: '8px',
    lineHeight: 1.5,
  },
  section: {
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInline: densityTokens['--lobe-density-content-gap'],
  },
  subtitle: {
    color: cssVar.colorTextSecondary,
  },
  // Empty state under the heading: one muted line whose two actions are
  // inline text buttons, so it never outweighs sections that hold content.
  emptyLine: {
    display: 'flex',
    flexWrap: 'wrap',
    rowGap: '4px',
    columnGap: '6px',
    alignItems: 'center',
    paddingInlineStart: '24px',
    fontSize: '12px',
    lineHeight: '20px',
    color: cssVar.colorTextTertiary,
  },
  emptyLink: {
    cursor: 'pointer',
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: '4px',
    font: 'inherit',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    textDecoration: 'underline',
    textUnderlineOffset: '3px',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '2px' },
  },
});

/** Working item: a draft plus a stable client id, so reorder/edit is jitter-free. */
interface DraftItem extends VerifyCriterionDraft {
  /** Persisted logical identity. Kept across edits so Acceptance can join later runs. */
  criterionId?: string;
  /** Stable client-side id for list keys + dnd; not the persisted criterion id. */
  id: string;
}

let idSeq = 0;
const nextUid = () => `vc_${Date.now().toString(36)}_${(idSeq += 1)}`;

const toDraftItem = (draft: VerifyCriterionDraft, criterionId?: string): DraftItem => ({
  ...draft,
  criterionId,
  id: nextUid(),
});

export const isInvalidProviderApiKeyError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;

  const errorRecord = error as {
    data?: { errorData?: { errorType?: unknown }; errorType?: unknown };
    errorType?: unknown;
    message?: unknown;
  };

  return [
    errorRecord.errorType,
    errorRecord.message,
    errorRecord.data?.errorType,
    errorRecord.data?.errorData?.errorType,
  ].includes(AgentRuntimeErrorType.InvalidProviderAPIKey);
};

/** Snapshot task-owned criteria into independent rows before mounting them on a reusable rubric. */
export const toTemplateCriterionDrafts = (drafts: DraftItem[]): VerifyCriterionDraft[] =>
  drafts
    .filter((draft) => draft.title.trim().length > 0)
    .map(({ criterionId: _criterionId, id: _id, ...draft }) => ({
      ...draft,
      title: draft.title.trim(),
    }));

const TaskVerifyConfig = memo(() => {
  const { t } = useTranslation(['chat', 'verify']);

  const { allowed: canEditTask } = usePermission('create_content');

  const taskId = useTaskStore(taskDetailSelectors.activeTaskId);
  const taskDescription = useTaskStore(taskDetailSelectors.activeTaskDescription);
  const taskInstruction = useTaskStore(taskDetailSelectors.activeTaskInstruction);
  const taskName = useTaskStore(taskDetailSelectors.activeTaskName);
  const verify = useTaskStore(taskDetailSelectors.activeTaskVerifyConfig);
  const taskAcceptanceGoal = resolveTaskAcceptanceGoal({
    description: taskDescription,
    instruction: taskInstruction,
    name: taskName,
  });
  const savedCount = verify?.verifyCriteriaIds?.length ?? 0;

  const { data: rubrics, mutate: refreshRubrics } = useRubrics();

  // ---- local working state ----
  const [requirement, setRequirement] = useState(verify?.requirement ?? '');
  const [enabled, setEnabled] = useState(verify?.enabled !== false);
  const [drafts, setDrafts] = useState<DraftItem[]>([]);
  const [generating, setGenerating] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  // Collapsed by default — the section is revealed by clicking the "+" trigger,
  // so it never sits open and noisy on a task that hasn't configured acceptance.
  const [expanded, setExpanded] = useState(false);

  // Hydrate the working list once per task from the persisted criterion ids.
  const hydratedTaskRef = useRef<string | null>(null);
  const criterionIds = useSingleton(() => new Map<string, string>());
  useEffect(() => {
    if (!taskId) return;
    if (hydratedTaskRef.current === taskId) return;
    hydratedTaskRef.current = taskId;
    setRequirement(verify?.requirement ?? '');
    setEnabled(verify?.enabled !== false);
    setShowTemplatePicker(false);
    criterionIds.clear();

    const ids = verify?.verifyCriteriaIds ?? [];
    if (ids.length === 0) {
      setDrafts([]);
      setHydrated(true);
      return;
    }
    setHydrated(false);
    verifyService
      .listCriteria()
      .then((all) => {
        const byId = new Map(all.map((c) => [c.id, c]));
        const ordered = ids
          .map((id) => byId.get(id))
          .filter((c): c is NonNullable<typeof c> => Boolean(c))
          .map((c) =>
            toDraftItem(
              {
                description: c.description ?? undefined,
                documentId: c.documentId,
                required: c.required,
                title: c.title,
                verifierConfig: c.verifierConfig ?? undefined,
                verifierType: c.verifierType,
              },
              c.id,
            ),
          );
        criterionIds.clear();
        for (const draft of ordered) {
          if (draft.criterionId) criterionIds.set(draft.id, draft.criterionId);
        }
        setDrafts(ordered);
      })
      .finally(() => setHydrated(true));
  }, [criterionIds, taskId, verify?.verifyCriteriaIds, verify?.requirement, verify?.enabled]);

  // ---- debounced persistence ----
  const saveTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Latest not-yet-flushed payload; the debounce timer (or unmount flush) reads it.
  const pendingRef = useRef<{
    drafts: DraftItem[];
    enabled: boolean;
    requirement: string;
  } | null>(null);
  const savingRef = useRef(false);

  const doSave = useCallback(async () => {
    if (!taskId || savingRef.current) return;
    savingRef.current = true;
    try {
      while (pendingRef.current) {
        const payload = pendingRef.current;
        pendingRef.current = null;
        const cleaned = payload.drafts
          .filter((d) => d.title.trim().length > 0)
          .map((draft) => ({
            ...draft,
            criterionId: criterionIds.get(draft.id) ?? draft.criterionId,
          }));
        const requirement = payload.requirement.trim() || null;
        if (cleaned.length === 0) {
          await useTaskStore.getState().updateVerifyConfig(taskId, {
            enabled: payload.enabled,
            requirement,
            verifyCriteriaIds: null,
          });
          continue;
        }

        const existing = cleaned.filter((draft): draft is DraftItem & { criterionId: string } =>
          Boolean(draft.criterionId),
        );
        const localIds = await verifyService.forkRubricCriteria(
          existing.map(({ criterionId }) => criterionId),
        );
        existing.forEach((draft, index) => {
          draft.criterionId = localIds[index];
          criterionIds.set(draft.id, localIds[index]);
        });
        await Promise.all(
          existing.map(
            ({
              criterionId,
              description,
              documentId,
              required,
              title,
              verifierConfig,
              verifierType,
            }) =>
              verifyService.updateCriterion(criterionId, {
                description: description ?? null,
                documentId: documentId ?? null,
                required,
                title: title.trim(),
                verifierConfig,
                verifierType,
              }),
          ),
        );

        const additions = cleaned.filter((draft) => !draft.criterionId);
        const createdIds =
          additions.length === 0
            ? []
            : await verifyService.createCriteria(
                additions.map(({ criterionId: _criterionId, id: _id, ...draft }) => ({
                  ...draft,
                  title: draft.title.trim(),
                })),
              );
        additions.forEach((draft, index) => {
          draft.criterionId = createdIds[index];
          criterionIds.set(draft.id, createdIds[index]);
        });
        const ids = cleaned.map(({ criterionId }) => criterionId!);
        await useTaskStore.getState().updateVerifyConfig(taskId, {
          enabled: payload.enabled,
          requirement,
          verifyCriteriaIds: ids,
        });
        setDrafts((current) =>
          current.map((draft) => ({
            ...draft,
            criterionId: criterionIds.get(draft.id) ?? draft.criterionId,
          })),
        );
      }
    } catch (e) {
      console.error('[TaskVerifyConfig] Failed to save:', e);
    } finally {
      savingRef.current = false;
    }
  }, [criterionIds, taskId]);

  const persist = useCallback(
    (nextDrafts: DraftItem[], nextEnabled: boolean, nextRequirement: string) => {
      if (!taskId) return;
      pendingRef.current = {
        drafts: nextDrafts,
        enabled: nextEnabled,
        requirement: nextRequirement,
      };
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => void doSave(), SAVE_DEBOUNCE_MS);
    },
    [taskId, doSave],
  );

  // On unmount, FLUSH any debounced-but-unsaved edit instead of dropping it —
  // this editor has no explicit Save button, so the timer is the only path.
  useEffect(
    () => () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (pendingRef.current) void doSave();
    },
    [doSave],
  );

  const commit = useCallback(
    (nextDrafts: DraftItem[], opts?: { enabled?: boolean; requirement?: string }) => {
      setDrafts(nextDrafts);
      const nextEnabled = opts?.enabled ?? enabled;
      const nextRequirement = opts?.requirement ?? requirement;
      if (opts?.enabled !== undefined) setEnabled(opts.enabled);
      if (opts?.requirement !== undefined) setRequirement(opts.requirement);
      persist(nextDrafts, nextEnabled, nextRequirement);
    },
    [enabled, requirement, persist],
  );

  // ---- actions ----
  const generateCriteria = useCallback(
    async (goal: string) => {
      if (!goal || generating) return;
      setExpanded(true);
      setRequirement(goal);
      setGenerating(true);
      try {
        const generated = await verifyService.generateCriteria({
          context: taskName?.trim() ? `Task: ${taskName.trim()}` : undefined,
          goal,
          maxCriteria: 8,
        });
        if (generated.length === 0) throw new Error('No acceptance criteria were generated.');
        const items = generated.map((draft) => toDraftItem(draft));
        commit(items, { enabled: true, requirement: goal });
      } catch (error) {
        console.error('[TaskVerifyConfig] generate failed:', error);
        toast.error(
          isInvalidProviderApiKeyError(error)
            ? t('verifyConfig.generateInvalidPlanModelKey')
            : t('verifyConfig.generateFailed'),
        );
      } finally {
        setGenerating(false);
      }
    },
    [commit, generating, t, taskName],
  );

  const handleGenerate = useCallback(async () => {
    const goal = requirement.trim();
    if (!goal || generating) return;
    await generateCriteria(goal);
  }, [generateCriteria, generating, requirement]);

  const handleCollapsedClick = useCallback(() => {
    // Configured, or nothing to draft from: open the editor instead of generating.
    if (savedCount > 0 || requirement.trim() || !taskAcceptanceGoal) {
      setExpanded(true);
      return;
    }
    void generateCriteria(taskAcceptanceGoal);
  }, [generateCriteria, requirement, savedCount, taskAcceptanceGoal]);

  const handleRemove = useCallback(
    (id: string) => {
      commit(drafts.filter((d) => d.id !== id));
    },
    [drafts, commit],
  );

  // One-click teardown of the whole acceptance config; collapses back to the
  // "+" trigger instead of leaving an empty editor open.
  const handleRemoveAll = useCallback(() => {
    confirmModal({
      content: t('taskDetail.acceptance.removeConfirm.content'),
      okButtonProps: { danger: true },
      okText: t('taskDetail.acceptance.removeConfirm.ok'),
      onOk: () => {
        setExpanded(false);
        commit([], { enabled: false, requirement: '' });
      },
      title: t('taskDetail.acceptance.removeConfirm.title'),
    });
  }, [commit, t]);

  // New criteria are authored in the detail modal, not via an inline empty row —
  // so a half-typed criterion never leaks into the read-only preview.
  const handleManualAdd = useCallback(() => {
    openCriterionEditModal({
      criterion: { required: true, title: '', verifierType: 'llm' },
      isNew: true,
      onSubmit: (next) => commit([...drafts, toDraftItem(next)]),
    });
  }, [drafts, commit]);

  // Every row edits itself through the shared criterion modal — the same
  // interaction goal creation uses, so the two entries stay consistent.
  const openCriterionDetail = useCallback(
    (item: DraftItem) => {
      openCriterionEditModal({
        criterion: item,
        onDelete: () => handleRemove(item.id),
        onSubmit: (next) =>
          commit(drafts.map((draft) => (draft.id === item.id ? { ...draft, ...next } : draft))),
      });
    },
    [commit, drafts, handleRemove],
  );

  const handlePickTemplate = useCallback(
    async (rubricId: string) => {
      try {
        const criteria = await verifyService.getRubricCriteria(rubricId);
        const items = criteria.map((c) =>
          toDraftItem({
            description: c.description ?? undefined,
            documentId: c.documentId,
            required: c.required,
            title: c.title,
            verifierConfig: c.verifierConfig ?? undefined,
            verifierType: c.verifierType,
          }),
        );
        setShowTemplatePicker(false);
        commit(items);
      } catch (e) {
        console.error('[TaskVerifyConfig] template pick failed:', e);
      }
    },
    [commit],
  );

  const handleToggleEnabled = useCallback(
    (checked: boolean) => {
      commit(drafts, { enabled: checked });
    },
    [drafts, commit],
  );

  const handleRequirementChange = useCallback((value: string) => {
    setRequirement(value);
  }, []);

  const handleSaveAsTemplate = useCallback(async () => {
    const persistedIds = verify?.verifyCriteriaIds ?? [];
    if (persistedIds.length === 0) return;
    try {
      const title = (requirement.trim() || t('verifyConfig.empty.title')).slice(0, 60);
      // A rubric is a reusable snapshot, not another owner of the task's mutable
      // criterion rows. Clone the current definitions so later task edits cannot
      // silently rewrite this template or another task instantiated from it.
      const templateCriterionIds = await verifyService.createCriteria(
        toTemplateCriterionDrafts(drafts),
      );
      const rubric = await verifyService.createRubric({ title });
      await verifyService.setRubricCriteria(
        rubric.id,
        templateCriterionIds.map((criterionId) => ({ criterionId })),
      );
      // The template list is persisted: list the new template now, not after a reload.
      void refreshRubrics();
      toast.success(t('verifyConfig.saveAsTemplateSuccess'));
    } catch (e) {
      console.error('[TaskVerifyConfig] save as template failed:', e);
    }
  }, [drafts, verify?.verifyCriteriaIds, refreshRubrics, requirement, t]);

  const rubricOptions = useMemo(
    () => (rubrics ?? []).map((r) => ({ label: r.title, value: r.id })),
    [rubrics],
  );

  if (!taskId) return null;
  // The whole section is an editor surface; hide it when the user can't edit.
  if (!canEditTask) return null;

  const hasConfig = drafts.length > 0;

  // ---- Collapsed (default) ----
  if (!expanded) {
    // A task may have verify configured via the natural-language requirement only
    // (config.verify.requirement) without ever materializing structured criteria.
    // Treat that as "configured" too, so the panel never reads as "never set".
    const requirementPreview = requirement.trim();
    const isConfigured = savedCount > 0 || requirementPreview.length > 0;

    // Nothing configured: a plain heading like every other section, with the
    // empty state and its two ways in underneath — not a toggle that hides them.
    if (!isConfigured) {
      return (
        <Flexbox gap={4}>
          <TaskSectionHeader icon={ShieldCheck} title={t('verifyConfig.empty.title')} />
          <div {...stylex.props(styles.emptyLine)}>
            <span>{t('verifyConfig.emptyState')}</span>
            <button
              type={'button'}
              onClick={handleCollapsedClick}
              {...stylex.props(styles.emptyLink)}
            >
              {t('verifyConfig.collapsedHint')}
            </button>
            <span aria-hidden>·</span>
            <button
              type={'button'}
              {...stylex.props(styles.emptyLink)}
              onClick={() => {
                setExpanded(true);
                handleManualAdd();
              }}
            >
              {t('verifyConfig.manualAdd')}
            </button>
          </div>
        </Flexbox>
      );
    }

    const trigger = (
      <TaskSectionHeader
        count={savedCount > 0 ? t('verifyConfig.criteriaCount', { count: savedCount }) : undefined}
        icon={ShieldCheck}
        isOpen={false}
        title={t('verifyConfig.empty.title')}
        onToggle={handleCollapsedClick}
      />
    );
    // A requirement sentence without structured criteria is readable content:
    // flat body text below the heading, not part of the clickable toggle.
    if (savedCount > 0) return trigger;
    return (
      <Flexbox gap={2}>
        {trigger}
        <Text className={stylex.props(styles.collapsedRequirement).className} fontSize={14}>
          {requirementPreview}
        </Text>
      </Flexbox>
    );
  }

  // ---- B. generating ----
  if (generating) {
    return (
      <Block className={stylex.props(styles.section).className} variant={'outlined'}>
        <Flexbox horizontal align={'center'} gap={12}>
          <Spin size="middle" variant="network" />
          <Text className={stylex.props(styles.subtitle).className}>
            {t('verifyConfig.generating')}
          </Text>
        </Flexbox>
      </Block>
    );
  }

  // ---- A. empty ----
  if (!hasConfig) {
    // Secondary "add criteria" paths (manual / from template) collapse into a
    // single overflow menu so the empty state keeps one clear focus: the
    // requirement textarea. Both live in the header, not as body buttons.
    const addMenuItems: DropdownItem[] = [
      {
        icon: <Icon icon={Plus} />,
        key: 'manual-add',
        label: t('verifyConfig.manualAdd'),
        onClick: handleManualAdd,
      },
      {
        icon: <Icon icon={ChevronRight} />,
        key: 'from-template',
        label: t('verifyConfig.fromTemplate'),
        onClick: () => setShowTemplatePicker((v) => !v),
      },
    ];
    return (
      <Block className={stylex.props(styles.section).className} variant={'outlined'}>
        <Flexbox gap={12}>
          <Flexbox horizontal align={'center'} justify={'space-between'}>
            <Flexbox horizontal align={'center'} gap={8}>
              <Icon color={cssVar.colorTextDescription} icon={ShieldCheck} />
              <Text weight={500}>{t('verifyConfig.empty.title')}</Text>
            </Flexbox>
            {/* Actions live top-right, de-emphasized, so they never outweigh the
                requirement input that is the empty state's primary focus. */}
            <Flexbox horizontal align={'center'} gap={4}>
              <Button
                disabled={!requirement.trim()}
                icon={Sparkles}
                size={'small'}
                onClick={handleGenerate}
              >
                {t('verifyConfig.generate')}
              </Button>
              <DropdownMenu items={addMenuItems} placement={'bottomRight'}>
                <ActionIcon
                  aria-label={t('verifyConfig.moreActions')}
                  icon={MoreHorizontal}
                  size={'small'}
                />
              </DropdownMenu>
              <ActionIcon
                aria-label={t('taskDetail.runCollapse')}
                icon={ChevronUp}
                size={'small'}
                onClick={() => setExpanded(false)}
              />
            </Flexbox>
          </Flexbox>
          <Text className={stylex.props(styles.subtitle).className}>
            {requirement.trim()
              ? t('verifyConfig.empty.materializeHint')
              : t('verifyConfig.empty.subtitle')}
          </Text>
          <TextArea
            autoSize={{ maxRows: 4, minRows: 2 }}
            placeholder={t('verifyConfig.requirementPlaceholder')}
            value={requirement}
            onChange={(e) => handleRequirementChange(e.target.value)}
            onBlur={() => {
              const trimmed = requirement.trim();
              // A no-op blur (focus the field, click away) must NOT enable a gate:
              // an empty requirement with no criteria would persist
              // { enabled: true, requirement: null }, which the server reads as a
              // holistic "verify everything" gate while the collapsed UI still
              // looks unconfigured. Skip entirely when nothing is configured;
              // otherwise tie `enabled` to whether a real requirement exists, so
              // clearing the field disables the requirement-only gate.
              if (!trimmed && !verify?.requirement && savedCount === 0) return;
              commit(drafts, { enabled: trimmed.length > 0, requirement });
            }}
          />
          {showTemplatePicker ? (
            <Select
              options={rubricOptions}
              placeholder={t('verifyConfig.templatePlaceholder')}
              onChange={handlePickTemplate}
            />
          ) : null}
        </Flexbox>
      </Block>
    );
  }

  // ---- C. configured ----
  const requirementText = requirement.trim();

  // Reviewer contract: the configured header exposes ONE overflow trigger; enable,
  // regenerate, and remove all live inside it so the title row stays a single
  // affordance. There is no edit *mode* — every row edits itself through the
  // shared criterion modal, the same interaction goal creation uses.
  const headerMenuItems: DropdownItem[] = [
    {
      checked: enabled,
      key: 'enabled',
      label: t('verifyConfig.enable'),
      onCheckedChange: handleToggleEnabled,
      type: 'checkbox',
    },
    {
      disabled: !requirementText,
      icon: <Icon icon={RotateCcw} />,
      key: 'regenerate',
      label: t('verifyConfig.regenerate'),
      onClick: handleGenerate,
    },
    {
      disabled: !hydrated || (verify?.verifyCriteriaIds?.length ?? 0) === 0,
      key: 'save-as-template',
      label: t('verifyConfig.saveAsTemplate'),
      onClick: () => void handleSaveAsTemplate(),
    },
    { type: 'divider' },
    {
      danger: true,
      icon: <Icon icon={Trash} />,
      key: 'remove',
      label: t('taskDetail.acceptance.remove'),
      onClick: handleRemoveAll,
    },
  ];

  return (
    // No inset of its own: the header must start on the same edge as every other
    // section heading on the page.
    <Flexbox>
      <Flexbox gap={12}>
        {/* Definition and result modes share one title contract. Mode-specific
            controls stay on the right without changing the information hierarchy. */}
        <TaskSectionHeader
          count={drafts.length || undefined}
          icon={ShieldCheck}
          title={t('verifyConfig.empty.title')}
          extra={
            <DropdownMenu items={headerMenuItems} placement={'bottomRight'}>
              <ActionIcon
                icon={MoreHorizontal}
                size={'small'}
                title={t('verifyConfig.moreActions')}
              />
            </DropdownMenu>
          }
          onToggle={() => setExpanded(false)}
        />

        <Flexbox gap={6}>
          <Text className={stylex.props(styles.subtitle).className} fontSize={12}>
            {t('taskDetail.acceptance.goal')}
          </Text>
          <Text type={requirementText ? undefined : 'secondary'}>
            {requirementText || t('verifyConfig.requirementEmpty')}
          </Text>
        </Flexbox>

        <CriterionList>
          {drafts.map((item, index) => (
            <CriterionRow
              key={item.id}
              seq={index + 1}
              title={item.title || t('verifyConfig.criterionTitlePlaceholder')}
              actions={
                // Edit and delete both fold into one per-row overflow, so the
                // row at rest shows a single quiet trigger.
                <DropdownMenu
                  placement={'bottomRight'}
                  items={[
                    {
                      icon: <Icon icon={Pencil} />,
                      key: 'edit',
                      label: t('verifyConfig.edit'),
                      onClick: () => openCriterionDetail(item),
                    },
                    {
                      danger: true,
                      icon: <Icon icon={Trash} />,
                      key: 'remove',
                      label: t('verifyConfig.removeCriterion'),
                      onClick: () => handleRemove(item.id),
                    },
                  ]}
                >
                  <ActionIcon
                    icon={MoreHorizontal}
                    size={'small'}
                    title={t('verifyConfig.moreActions')}
                    onClick={(event) => event.stopPropagation()}
                  />
                </DropdownMenu>
              }
              icon={
                <Icon
                  color={cssVar.colorTextQuaternary}
                  icon={CircleDashed}
                  style={{ flex: 'none' }}
                />
              }
              onOpen={() => openCriterionDetail(item)}
            >
              {item.verifierType ? (
                <Tag>
                  {t(`criterion.verifierType.${item.verifierType}` as const, { ns: 'verify' })}
                </Tag>
              ) : null}
              <CriterionRequiredChip required={item.required !== false} />
            </CriterionRow>
          ))}
        </CriterionList>

        <Flexbox horizontal align={'center'} gap={8}>
          <Button icon={Plus} size={'small'} variant={'ghost'} onClick={handleManualAdd}>
            {t('verifyConfig.addCriterion')}
          </Button>
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
});

export default TaskVerifyConfig;
